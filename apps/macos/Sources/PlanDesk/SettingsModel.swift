import AppKit
import Observation
import PlanDeskCore

/// The settings window's form: what the runner's `config` command printed, and a draft of it. The
/// draft is saved with one `set`; a repository is added and removed at once. Every change goes
/// through the runner's own commands, so its rules are the only ones.
@Observable
final class SettingsModel {
  /// What the config said when it was last read.
  private(set) var loaded: SettingsDraft?
  /// What the form shows. nil: nothing to edit, and `problem` says why once the reading is over.
  var draft: SettingsDraft? {
    // A sentence about what was refused is over once the form says something else.
    didSet { if draft != oldValue { problem = nil } }
  }
  /// Every permission mode the runner knows.
  private(set) var modes: [String] = []
  /// The runner's sentence: why there is nothing to edit, or why a change was not made.
  private(set) var problem: String?

  @ObservationIgnored private let app: AppModel

  init(app: AppModel) {
    self.app = app
  }

  /// The draft says something else than the config.
  var hasChanges: Bool { patch != nil }

  var canSave: Bool { hasChanges && !app.busy }

  /// What `set` would be given now.
  private var patch: String? {
    if let draft, let loaded { draft.patch(from: loaded) } else { nil }
  }

  /// Reads the settings and makes them the draft.
  func load() async {
    await load(keepingChangesSince: nil)
  }

  /// For when the window is shown again: what the config says now, unless changes wait here.
  func refresh() async {
    if !hasChanges { await load() }
  }

  func revert() async {
    await load()
  }

  /// Puts the draft back to what was read, without reading again.
  func discard() {
    draft = loaded
    problem = nil
  }

  /// Saves what was changed, with one `set`. False when it was not saved: the draft is kept, and
  /// `problem` says why unless it was the person who said no.
  func save() async -> Bool {
    guard let sent = draft, let loaded, let patch = sent.patch(from: loaded) else { return true }
    if sent.movesPlanDesk(from: loaded), !mayMove(to: sent.server) { return false }
    do {
      try await app.run(.set(patch: patch))
    } catch {
      problem = error.localizedDescription
      return false
    }
    await load(keepingChangesSince: sent)
    return true
  }

  /// The menu's "Add repository", from the window. The panel is run here, in the button's own
  /// action as the menu runs it, and only the command in a task: for as long as a panel run
  /// inside a task of the main actor is up, nothing else on the main queue runs, and this panel
  /// is drawn by another program.
  func addRepository() {
    guard let folder = app.chooseRepository() else { return }
    Task { await change(.add(path: folder.path)) }
  }

  func remove(_ name: String) async {
    let alert = NSAlert()
    alert.messageText = "Remove \"\(name)\"?"
    alert.informativeText = "The runner starts nothing more for it. Its folder, its branches and its worktrees stay."
    alert.addButton(withTitle: "Remove")
    alert.addButton(withTitle: "Cancel")
    guard alert.runModal() == .alertFirstButtonReturn else { return }
    await change(.remove(project: name))
  }

  /// Runs a command that changes the list of repositories at once, then reads the list again.
  private func change(_ command: RunnerCommand) async {
    let before = loaded
    do {
      try await app.run(command)
    } catch {
      problem = error.localizedDescription
      return
    }
    await load(keepingChangesSince: before)
  }

  /// Reads the settings. What was changed in the form since `base` is put onto what was read; with
  /// no `base`, the form shows what was read.
  private func load(keepingChangesSince base: SettingsDraft?) async {
    do {
      let report = try SettingsReport(lines: try await app.run(.config))
      let fresh = SettingsDraft(report)
      // `draft` is read here, after the command: what was typed while it ran is in it.
      draft = if let base, let draft { draft.carried(from: base, onto: fresh) } else { fresh }
      loaded = fresh
      modes = report.permissionModes
      problem = nil
    } catch {
      loaded = nil
      draft = nil
      problem = error.localizedDescription
    }
  }

  /// Another Plan desk while agents run: the runner stops them, so the person is asked first.
  private func mayMove(to address: String) -> Bool {
    let running = app.state.status?.running.count ?? 0
    guard running > 0 else { return true }
    let agents = running == 1 ? "the agent" : "the \(running) agents"
    let alert = NSAlert()
    alert.messageText = "Move the runner to another Plan desk?"
    alert.informativeText =
      "The runner stops \(agents) it runs now and starts over with \(address.trimmingCharacters(in: .whitespacesAndNewlines)). It may need a sign-in there."
    alert.addButton(withTitle: "Move")
    alert.addButton(withTitle: "Cancel")
    return alert.runModal() == .alertFirstButtonReturn
  }
}
