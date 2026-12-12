import PlanDeskCore
import SwiftUI

/// The runner in the menu bar: what it does now, and the few things to set. Everything about tasks
/// is in Plan desk itself.
@main
struct PlanDeskApp: App {
  // Not @State: the model is made once and observed, and @State is a macro that the command line
  // tools alone (without Xcode) cannot expand.
  private let model = AppModel()

  var body: some Scene {
    MenuBarExtra {
      MenuContent(model: model)
    } label: {
      let summary = MenuSummary(state: model.state)
      Image(systemName: summary.symbol)
        .accessibilityLabel("Plan desk runner: \(summary.headline)")
    }
    .menuBarExtraStyle(.menu)
  }
}
