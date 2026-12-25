import AppKit
import PlanDeskCore
import SwiftUI

/// The one New project window: made at the first opening and kept, with what was typed in it.
final class NewProjectWindow: NSObject {
  private static let locationKey = "NewProjectLocation"
  private let model: NewProjectModel
  private let window: NSWindow

  /// Where new projects go: the folder chosen last time, else where most served repositories are.
  static func location(served: [String]) -> URL {
    if let chosen = UserDefaults.standard.string(forKey: locationKey), FileManager.default.fileExists(atPath: chosen) {
      return NewProjectModel.place(for: URL(filePath: chosen, directoryHint: .isDirectory))
    }
    return NewProjectModel.defaultLocation(served: served, home: FileManager.default.homeDirectoryForCurrentUser)
  }

  init(app: AppModel, location: URL) {
    model = NewProjectModel(location: location) { [weak app] command in
      guard let app else { throw CommandFailed.noProgram }
      return try await app.run(command)
    }
    let window = EditingWindow(
      contentRect: NSRect(x: 0, y: 0, width: 560, height: 520),
      styleMask: [.titled, .closable, .miniaturizable, .resizable],
      backing: .buffered,
      defer: true
    )
    window.quit = { [weak app] in app?.quit() }
    self.window = window
    super.init()
    window.title = "New project"
    window.isReleasedWhenClosed = false
    window.contentView = NSHostingView(
      rootView: NewProjectView(
        model: model,
        chooseLocation: { [weak self] in self?.chooseLocation() },
        close: { [weak window] in window?.close() },
        showInFinder: { [weak self] in self?.showCreated() },
        openPlanDesk: { [weak app] in app?.openPlanDesk() },
        created: { [weak app] in app?.projectCreated() }))
    window.contentMinSize = NSSize(width: 460, height: 420)
    window.center()
  }

  func show() {
    // Asked for a new project: the form, not the one made last.
    model.startAnother()
    // Without a Dock icon the app is not in front by itself, and the window would open behind.
    NSApplication.shared.activate()
    window.makeKeyAndOrderFront(nil)
  }

  /// Another folder for new projects, remembered for the next time.
  private func chooseLocation() {
    let panel = NSOpenPanel()
    panel.canChooseDirectories = true
    panel.canChooseFiles = false
    panel.canCreateDirectories = true
    panel.allowsMultipleSelection = false
    panel.directoryURL = model.location
    panel.message = "Choose the folder new projects are made in."
    panel.prompt = "Choose"
    guard panel.runModal() == .OK, let url = panel.url else { return }
    let place = NewProjectModel.place(for: url)
    model.location = place
    UserDefaults.standard.set(place.path(percentEncoded: false), forKey: Self.locationKey)
  }

  /// The project just made, in the Finder.
  private func showCreated() {
    guard let path = model.lastCreated else { return }
    NSWorkspace.shared.activateFileViewerSelecting([URL(filePath: path)])
  }
}

private struct NewProjectView: View {
  let model: NewProjectModel
  let chooseLocation: () -> Void
  let close: () -> Void
  let showInFinder: () -> Void
  let openPlanDesk: () -> Void
  let created: () -> Void

  var body: some View {
    if let said = model.created {
      done(said)
    } else {
      form
    }
  }

  /// The project just made, in place of the form: an empty form looks as if nothing was made.
  private func done(_ said: String) -> some View {
    VStack(spacing: 14) {
      Spacer(minLength: 0)
      Image(systemName: "checkmark.circle.fill")
        .font(.system(size: 44))
        .foregroundStyle(.green)
        .accessibilityHidden(true)
      Text("\(model.createdName ?? "The project") is ready").font(.title2.weight(.semibold))
      Text(said)
        .foregroundStyle(.secondary)
        .multilineTextAlignment(.center)
        .textSelection(.enabled)
      HStack(spacing: 8) {
        Button("Show in Finder", action: showInFinder)
        Button("Open Plan desk", action: openPlanDesk)
      }
      Spacer(minLength: 0)
      HStack {
        Button("Make another project") { model.startAnother() }
        Spacer()
        Button("Close", action: close)
          .keyboardShortcut(.cancelAction)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .padding(20)
  }

  private var form: some View {
    VStack(alignment: .leading, spacing: 14) {
      VStack(alignment: .leading, spacing: 6) {
        Text("What is the project?").font(.headline)
        Text("Describe it as you would to Claude. It becomes PROMPT.md and the README, and the names below come from it.")
          .font(.callout).foregroundStyle(.secondary)
        TextEditor(text: Binding { model.description } set: { model.description = $0 })
          .font(.body)
          .frame(minHeight: 120)
          .overlay(RoundedRectangle(cornerRadius: 5).stroke(.quaternary))
      }

      HStack(spacing: 8) {
        Button(model.suggesting ? "Asking Claude…" : "Suggest names") { Task { await model.suggest() } }
          .disabled(!model.canSuggest)
        if model.suggesting { ProgressView().controlSize(.small) }
      }
      if !model.suggestions.isEmpty {
        // Wraps: five names may not fit on one line.
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 6, alignment: .leading)], alignment: .leading, spacing: 6) {
          ForEach(model.suggestions, id: \.self) { suggestion in
            if model.name == suggestion {
              Button(suggestion) { model.name = suggestion }.buttonStyle(.borderedProminent)
            } else {
              Button(suggestion) { model.name = suggestion }.buttonStyle(.bordered)
            }
          }
        }
      }

      VStack(alignment: .leading, spacing: 6) {
        Text("Name").font(.headline)
        TextField("macro-compass", text: Binding { model.name } set: { model.name = $0 })
          .textFieldStyle(.roundedBorder)
          .font(.system(.body, design: .monospaced))
        if let problem = model.nameProblem {
          Text(problem).font(.caption).foregroundStyle(.red)
        }
      }

      HStack(spacing: 6) {
        Text("In").foregroundStyle(.secondary)
        Text(model.location.path(percentEncoded: false))
          .font(.system(.callout, design: .monospaced))
          .lineLimit(1)
          .truncationMode(.middle)
        Button("Change…", action: chooseLocation)
      }

      if let problem = model.problem {
        Label(problem, systemImage: "exclamationmark.triangle").foregroundStyle(.red).textSelection(.enabled)
      }

      Spacer(minLength: 0)
      HStack {
        Text("Git with a first commit, README.md and PROMPT.md; then the runner serves it.")
          .font(.caption).foregroundStyle(.secondary)
        Spacer()
        Button("Close", action: close)
          .keyboardShortcut(.cancelAction)
        Button(model.creating ? "Creating…" : "Create") {
          Task { if await model.create() { created() } }
        }
          .keyboardShortcut(.defaultAction)
          .disabled(!model.canCreate)
      }
    }
    .padding(20)
  }
}
