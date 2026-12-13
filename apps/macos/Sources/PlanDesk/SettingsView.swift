import PlanDeskCore
import SwiftUI

/// The settings window: the draft as a form, then Revert and Save. Which values there are, and
/// what a change of them sends to the runner, is `SettingsDraft`'s.
struct SettingsView: View {
  let model: SettingsModel
  let app: AppModel

  var body: some View {
    if let draft = model.draft {
      VStack(spacing: 0) {
        Form {
          general(draft)
          accounts(draft)
          repositories(draft)
        }
        .formStyle(.grouped)
        Divider()
        footer
      }
    } else {
      // Nothing was read: the runner's sentence says why, and the reading can be tried again.
      VStack(spacing: 14) {
        Text(model.problem ?? "Reading the settings…")
          .foregroundStyle(.secondary)
          .multilineTextAlignment(.center)
          .textSelection(.enabled)
        if model.problem != nil {
          Button("Try Again") { Task { await model.load() } }
        }
      }
      .padding(32)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
  }

  // MARK: The sections

  private func general(_ draft: SettingsDraft) -> some View {
    Section("General") {
      TextField(text: value(\.server, or: ""), prompt: Text("https://")) {
        Text("Plan desk")
        // What the menu says of the runner now.
        Text(MenuSummary(state: app.state).headline)
      }
      Picker("Default account", selection: value(\.defaultAccount, or: "")) {
        ForEach(draft.accounts) { account in
          Text(account.name).tag(account.name)
        }
      }
      Picker("Tasks at once", selection: value(\.tasksAtOnce, or: 1)) {
        ForEach(taskChoices(draft), id: \.self) { count in
          Text("\(count)").tag(count)
        }
      }
      LabeledContent("Longest run") {
        HStack(spacing: 6) {
          TextField("Longest run", text: value(\.longestRun, or: ""))
            .labelsHidden()
            .multilineTextAlignment(.trailing)
            .frame(width: 64)
          Text("minutes")
        }
      }
    }
  }

  @ViewBuilder private func accounts(_ draft: SettingsDraft) -> some View {
    ForEach(draft.accounts) { account in
      Section {
        LabeledContent {
          Text(health(of: account.name) ?? "")
        } label: {
          Text(account.name).fontWeight(.semibold)
        }
        Picker("Permission", selection: self.account(account.name, \.permissionMode, or: account.permissionMode)) {
          ForEach(permissionChoices(for: account), id: \.self) { mode in
            Text(mode == "bypassPermissions" ? "bypassPermissions (set in the file)" : mode).tag(mode)
          }
        }
        Picker("Tool servers", selection: toolChoice(account)) {
          Text("All of the account's").tag(ToolChoice.all)
          Text("Plan desk only").tag(ToolChoice.planDeskOnly)
          Text("Plan desk and…").tag(ToolChoice.some)
        }
        if case .these = account.toolServers {
          if account.serverChoices.isEmpty {
            Text("Run a task with this account once to see its tool servers, or add one by name.")
              .foregroundStyle(.secondary)
          }
          ForEach(account.serverChoices, id: \.self) { name in
            Toggle(name, isOn: server(name, of: account.name))
          }
          HStack {
            TextField("Add a server", text: typedServer(account.name), prompt: Text("Server name"))
              .onSubmit { addServer(to: account.name) }
            Button("Add") { addServer(to: account.name) }
              .disabled((model.typedServers[account.name] ?? "").trimmingCharacters(in: .whitespaces).isEmpty)
          }
        }
      } header: {
        if account.name == draft.accounts.first?.name { Text("Accounts") }
      }
    }
  }

  @ViewBuilder private func repositories(_ draft: SettingsDraft) -> some View {
    ForEach(draft.repositories) { repository in
      Section {
        LabeledContent {
          Button("Remove") { Task { await model.remove(repository.name) } }
            .disabled(app.busy)
        } label: {
          Text(repository.name).fontWeight(.semibold)
          Text(repository.path)
        }
        TextField("Test command", text: self.repository(repository.name, \.testCommand, or: repository.testCommand), prompt: Text("None"))
        Picker("Hand in", selection: self.repository(repository.name, \.handIn, or: repository.handIn)) {
          Text("Pull request").tag(HandIn.pullRequest)
          Text("Branch on this Mac").tag(HandIn.branch)
          Text("As the remote decides: \(repository.remoteDelivers == .pr ? "pull request" : "branch on this Mac")").tag(HandIn.remoteDecides)
        }
      } header: {
        if repository.name == draft.repositories.first?.name { Text("Repositories") }
      }
    }
    Section {
      HStack {
        Button("Add repository…") { addRepository() }
          .disabled(app.busy)
        Button("New project…") { app.openNewProject() }
      }
    } header: {
      if draft.repositories.isEmpty { Text("Repositories") }
    }
  }

  private var footer: some View {
    VStack(alignment: .leading, spacing: 10) {
      if let problem = model.problem {
        Label(problem, systemImage: "exclamationmark.triangle")
          .foregroundStyle(.red)
          .textSelection(.enabled)
          .fixedSize(horizontal: false, vertical: true)
      }
      HStack {
        if app.busy {
          // Why the buttons are grey: a sign-in, say, waits for its browser for minutes.
          Text("A command of the runner is running. Changes wait until it is over.")
            .foregroundStyle(.secondary)
        }
        Spacer()
        Button("Revert") { Task { await model.revert() } }
          .disabled(app.busy)
        Button("Save") { Task { await model.save() } }
          .keyboardShortcut(.defaultAction)
          .disabled(!model.hasChanges || app.busy)
      }
    }
    .padding(16)
  }

  /// The menu's "Add repository", from the window. The panel is run here, in the button's own
  /// action as the menu runs it, and only the command in a task: for as long as a panel run
  /// inside a task of the main actor is up, nothing else on the main queue runs, and this panel
  /// is drawn by another program.
  private func addRepository() {
    guard let folder = app.chooseRepository() else { return }
    Task { await model.add(path: folder.path) }
  }

  // MARK: What the controls offer

  /// 1 to 8 and what the config says when that is more, as the menu's picker.
  private func taskChoices(_ draft: SettingsDraft) -> [Int] {
    let choices = ConfigStore.taskChoices(with: model.loaded?.tasksAtOnce ?? draft.tasksAtOnce)
    return choices.contains(draft.tasksAtOnce) ? choices : choices + [draft.tasksAtOnce]
  }

  /// By what the config says, not by the draft: bypassPermissions stays to go back to until
  /// another mode is saved.
  private func permissionChoices(for account: SettingsDraft.Account) -> [String] {
    let saved = model.loaded?.accounts.first { $0.name == account.name }?.permissionMode ?? account.permissionMode
    let choices = SettingsDraft.permissionChoices(of: model.modes, current: saved)
    return choices.contains(account.permissionMode) ? choices : choices + [account.permissionMode]
  }

  /// What the runner found of the account, while it runs.
  private func health(of account: String) -> String? {
    app.state.status?.profiles.first { $0.name == account }.map { $0.ok ? $0.detail : "Not usable: \($0.detail)" }
  }

  // MARK: The draft's values, for the controls

  private func value<Value>(_ path: WritableKeyPath<SettingsDraft, Value>, or none: Value) -> Binding<Value> {
    Binding {
      model.draft?[keyPath: path] ?? none
    } set: {
      model.draft?[keyPath: path] = $0
    }
  }

  /// By name, not by place in the list: the list changes when a repository comes or goes.
  private func account<Value>(_ name: String, _ path: WritableKeyPath<SettingsDraft.Account, Value>, or none: Value) -> Binding<Value> {
    Binding {
      model.draft?.accounts.first { $0.name == name }?[keyPath: path] ?? none
    } set: { new in
      guard let index = model.draft?.accounts.firstIndex(where: { $0.name == name }) else { return }
      model.draft?.accounts[index][keyPath: path] = new
    }
  }

  /// The three choices of the tool-server picker; "Plan desk and…" holds a list, ticked below it.
  private enum ToolChoice: Hashable { case all, planDeskOnly, some }

  private func toolChoice(_ account: SettingsDraft.Account) -> Binding<ToolChoice> {
    Binding {
      switch model.draft?.accounts.first(where: { $0.name == account.name })?.toolServers ?? account.toolServers {
      case .all: .all
      case .planDeskOnly: .planDeskOnly
      case .these: .some
      }
    } set: { choice in
      guard let index = model.draft?.accounts.firstIndex(where: { $0.name == account.name }) else { return }
      switch choice {
      case .all: model.draft?.accounts[index].toolServers = .all
      case .planDeskOnly: model.draft?.accounts[index].toolServers = .planDeskOnly
      case .some:
        if case .these = model.draft?.accounts[index].toolServers { return }
        model.draft?.accounts[index].toolServers = .these([])
      }
    }
  }

  /// One tick box of "Plan desk and…".
  private func server(_ name: String, of account: String) -> Binding<Bool> {
    Binding {
      guard case .these(let names)? = model.draft?.accounts.first(where: { $0.name == account })?.toolServers else { return false }
      return names.contains(name)
    } set: { on in
      guard let index = model.draft?.accounts.firstIndex(where: { $0.name == account }),
        case .these(var names)? = model.draft?.accounts[index].toolServers
      else { return }
      names.removeAll { $0 == name }
      if on { names.append(name) }
      model.draft?.accounts[index].toolServers = .these(names)
    }
  }

  private func typedServer(_ account: String) -> Binding<String> {
    Binding { model.typedServers[account] ?? "" } set: { model.typedServers[account] = $0 }
  }

  /// A server the runner has not seen yet, added by its name and ticked.
  private func addServer(to account: String) {
    let name = (model.typedServers[account] ?? "").trimmingCharacters(in: .whitespaces)
    guard !name.isEmpty else { return }
    server(name, of: account).wrappedValue = true
    model.typedServers[account] = ""
  }

  private func repository<Value>(_ name: String, _ path: WritableKeyPath<SettingsDraft.Repository, Value>, or none: Value) -> Binding<Value> {
    Binding {
      model.draft?.repositories.first { $0.name == name }?[keyPath: path] ?? none
    } set: { new in
      guard let index = model.draft?.repositories.firstIndex(where: { $0.name == name }) else { return }
      model.draft?.repositories[index][keyPath: path] = new
    }
  }
}
