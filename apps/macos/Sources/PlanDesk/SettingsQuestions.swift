import AppKit
import PlanDeskCore

/// The settings window's model, made for this app: its commands take the one turn the menu's
/// commands take, and its questions are alerts.
extension SettingsModel {
  convenience init(app: AppModel) {
    self.init(
      run: { try await app.run($0) },
      agents: { app.state.status?.running.count ?? 0 },
      ask: { question in
        let alert = NSAlert()
        switch question {
        case .remove(let project):
          alert.messageText = "Remove \"\(project)\"?"
          alert.informativeText = "The runner starts nothing more for it. Its folder, its branches and its worktrees stay."
          alert.addButton(withTitle: "Remove")
        case .move(let address, let agents):
          alert.messageText = "Move the runner to another Plan desk?"
          alert.informativeText =
            "The runner stops \(agents == 1 ? "the agent" : "the \(agents) agents") it runs now and starts over with \(address). It may need a sign-in there."
          alert.addButton(withTitle: "Move")
        }
        alert.addButton(withTitle: "Cancel")
        return alert.runModal() == .alertFirstButtonReturn
      })
  }
}
