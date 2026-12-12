import AppKit
import SwiftUI

/// The one settings window: made at the first opening and kept. It comes to the front as the
/// "Add repository" panel does, and asks before it closes with changes that are not saved.
final class SettingsWindow: NSObject, NSWindowDelegate {
  private let model: SettingsModel
  private let window: NSWindow

  init(app: AppModel) {
    model = SettingsModel(app: app)
    window = EditingWindow(
      contentRect: NSRect(x: 0, y: 0, width: 620, height: 680),
      styleMask: [.titled, .closable, .miniaturizable, .resizable],
      backing: .buffered,
      defer: true
    )
    super.init()
    window.title = "Plan desk Settings"
    // Closed, it is kept for the next opening.
    window.isReleasedWhenClosed = false
    window.contentView = NSHostingView(rootView: SettingsView(model: model, app: app))
    window.contentMinSize = NSSize(width: 520, height: 320)
    window.center()
    window.delegate = self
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

/// A window whose text fields take ⌘X, ⌘C, ⌘V, ⌘A and ⌘Z. In an app with an Edit menu these keys
/// are the menu's; a menu bar app shows no such menu, and the fields would not answer to them.
private final class EditingWindow: NSWindow {
  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    if super.performKeyEquivalent(with: event) { return true }
    guard event.type == .keyDown, let key = event.charactersIgnoringModifiers?.lowercased() else { return false }
    let action: Selector? =
      switch (event.modifierFlags.intersection([.command, .shift, .option, .control]), key) {
      case (.command, "x"): #selector(NSText.cut(_:))
      case (.command, "c"): #selector(NSText.copy(_:))
      case (.command, "v"): #selector(NSText.paste(_:))
      case (.command, "a"): #selector(NSText.selectAll(_:))
      case (.command, "z"): Selector(("undo:"))
      case ([.command, .shift], "z"): Selector(("redo:"))
      default: nil
      }
    guard let action else { return false }
    return NSApplication.shared.sendAction(action, to: nil, from: self)
  }
}
