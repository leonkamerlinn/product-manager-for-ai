import PlanDeskCore
import SwiftUI

/// The menu: the runner's state as lines of text, then the actions.
struct MenuContent: View {
  let model: AppModel

  var body: some View {
    let summary = MenuSummary(state: model.state)

    Text(summary.headline)
    lines(summary.notes)

    if model.state.status != nil {
      Divider()
      // The count, then a line for each running task, which opens the Agents window at it.
      lines(Array(summary.running.prefix(1)))
      ForEach(Array(zip(summary.running.dropFirst(), summary.runningTasks)), id: \.1) { line, task in
        Button(line) { model.openAgents(task: task) }
      }
      if let waiting = summary.waiting {
        Text(waiting)
      }
      if !summary.profiles.isEmpty {
        Divider()
        lines(summary.profiles)
      }
      if let problem = summary.lastProblem {
        Divider()
        Text(problem)
      }
    }

    Divider()
    Button("Open Plan desk") { model.openPlanDesk() }
    Button(model.config.paused ? "Resume" : "Pause") { model.setPaused(!model.config.paused) }
    Button("Sign in…") { model.signIn() }
      .disabled(!model.canStartCommand)
    Button("New project…") { model.openNewProject() }
    Button("Add repository…") { model.addRepository() }
      .disabled(!model.canStartCommand)
    Button("Agents…") { model.openAgents() }
      .keyboardShortcut("a", modifiers: [.command, .shift])
    // Without the runner's path too: the window then says why there is nothing to edit.
    Button("Settings…") { model.openSettings() }
      .keyboardShortcut(",")
    Picker("Maximum tasks at once", selection: maximumTasks) {
      ForEach(choices, id: \.self) { count in
        Text("\(count)").tag(count)
      }
    }
    Toggle("Start at login", isOn: startsAtLogin)
      .disabled(!model.canStartCommand)

    if let notice = model.notice {
      Divider()
      Text(notice)
    }

    Divider()
    Button("Quit") { model.quit() }
  }

  private func lines(_ texts: [String]) -> some View {
    ForEach(texts.indices, id: \.self) { index in
      Text(texts[index])
    }
  }

  private var choices: [Int] {
    ConfigStore.taskChoices(with: model.config.maxActiveTasks)
  }

  private var maximumTasks: Binding<Int> {
    Binding { model.config.maxActiveTasks } set: { model.setMaximumTasks($0) }
  }

  private var startsAtLogin: Binding<Bool> {
    Binding { model.startsAtLogin } set: { model.setStartsAtLogin($0) }
  }
}
