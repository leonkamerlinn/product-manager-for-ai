import AppKit
import PlanDeskCore
import SwiftUI

/// The one Agents window: made at the first opening and kept. It reads the runner's files only while
/// it is open.
final class AgentsWindow: NSObject, NSWindowDelegate {
  private let model: AgentsModel
  private let window: NSWindow

  init(app: AppModel, logs: URL) {
    model = AgentsModel(logs: logs) { [weak app] in Set(app?.state.status?.running.map(\.taskID) ?? []) }
    let window = EditingWindow(
      contentRect: NSRect(x: 0, y: 0, width: 1240, height: 780),
      styleMask: [.titled, .closable, .miniaturizable, .resizable],
      backing: .buffered,
      defer: true
    )
    window.quit = { [weak app] in app?.quit() }
    self.window = window
    super.init()
    window.title = "Agents"
    window.isReleasedWhenClosed = false
    window.contentView = NSHostingView(rootView: AgentsView(model: model))
    window.contentMinSize = NSSize(width: 900, height: 420)
    window.center()
    window.setFrameAutosaveName("PlanDeskAgents")
    window.delegate = self
  }

  /// Opens the window at the task's newest run, or as it was.
  func show(task: Int?) {
    model.start()
    Task { await model.select(task: task) }
    // Without a Dock icon the app is not in front by itself, and the window would open behind.
    NSApplication.shared.activate()
    window.makeKeyAndOrderFront(nil)
  }

  func windowWillClose(_ notification: Notification) {
    model.stop()
  }
}
