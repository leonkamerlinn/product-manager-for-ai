import AppKit
import PlanDeskCore
import SwiftUI

/// The one settings window: made at the first opening and kept. It comes to the front as the
/// "Add repository" panel does, and asks before it closes with changes that are not saved.
final class SettingsWindow: NSObject, NSWindowDelegate {
  private let model: SettingsModel
  private let window: NSWindow

  init(app: AppModel) {
    model = SettingsModel(app: app)
    let window = EditingWindow(
      contentRect: NSRect(x: 0, y: 0, width: 620, height: 680),
      styleMask: [.titled, .closable, .miniaturizable, .resizable],
      backing: .buffered,
      defer: true
    )
    // The menu's Quit, which asks about changes that are not saved.
    window.quit = { [weak app] in app?.quit() }
    self.window = window
    super.init()
    window.title = "Plan desk Settings"
    // Closed, it is kept for the next opening.
    window.isReleasedWhenClosed = false
    window.contentView = NSHostingView(rootView: SettingsView(model: model, app: app))
    window.contentMinSize = NSSize(width: 520, height: 320)
    window.center()
    window.delegate = self
  }

  /// Reads the settings again: a repository came or went elsewhere (New project).
  func reload() {
    Task { await model.refresh() }
  }

  func show() {
    Task { await model.refresh() }
    // Without a Dock icon the app is not in front by itself, and the window would open behind.
    NSApplication.shared.activate()
    window.makeKeyAndOrderFront(nil)
  }

  /// Whether the window may go. With changes that are not saved it asks first, and Save lets it
  /// go only when the save went through.
  func mayClose() async -> Bool {
    guard model.hasChanges else { return true }
    NSApplication.shared.activate()
    window.makeKeyAndOrderFront(nil)
    let alert = NSAlert()
    alert.messageText = "Save the changes to the settings?"
    alert.informativeText = "The runner has not been told about them yet."
    alert.addButton(withTitle: "Save")
    alert.addButton(withTitle: "Don't Save")
    alert.addButton(withTitle: "Cancel")
    switch alert.runModal() {
    case .alertFirstButtonReturn:
      return await model.save()
    case .alertSecondButtonReturn:
      model.discard()
      return true
    default:
      return false
    }
  }

  func windowShouldClose(_ sender: NSWindow) -> Bool {
    guard model.hasChanges else { return true }
    // `close()` does not ask again.
    Task { if await mayClose() { window.close() } }
    return false
  }
}

/// A window that answers the keys a menu bar would (`SettingsKey` says which): its text fields
/// take ⌘X, ⌘C, ⌘V, ⌘A and ⌘Z, and ⌘Q is the app's own Quit. In an app with a menu bar these keys
/// are the menus'; a menu bar app shows none. The window is asked before any menu is, so a menu
/// that is there but not shown does not quit the app past the question. The Agents window is one too.
final class EditingWindow: NSWindow {
  /// The app's own Quit.
  var quit: () -> Void = {}

  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    if super.performKeyEquivalent(with: event) { return true }
    let held = event.modifierFlags.intersection([.command, .shift, .option, .control])
    guard event.type == .keyDown, held == .command || held == [.command, .shift],
      let key = event.charactersIgnoringModifiers.flatMap({ SettingsKey($0.lowercased(), shift: held.contains(.shift)) })
    else { return false }
    guard let action = Self.action(for: key) else {
      quit()
      return true
    }
    return NSApplication.shared.sendAction(action, to: nil, from: self)
  }

  /// What the key sends to the field that is being typed in; nil for Quit, which is the app's.
  private static func action(for key: SettingsKey) -> Selector? {
    switch key {
    case .cut: #selector(NSText.cut(_:))
    case .copy: #selector(NSText.copy(_:))
    case .paste: #selector(NSText.paste(_:))
    case .selectAll: #selector(NSText.selectAll(_:))
    case .undo: Selector(("undo:"))
    case .redo: Selector(("redo:"))
    case .quit: nil
    }
  }
}
