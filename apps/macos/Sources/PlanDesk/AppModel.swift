import AppKit
import Observation
import PlanDeskCore
import UserNotifications

/// What the menu shows and does. It reads the runner's status and config files, sets two values in
/// the config, and starts the runner's own commands for the rest: the settings window works
/// through them too. It never talks to Plan desk.
@Observable
final class AppModel {
  private(set) var state = RunnerState.notRunning
  private(set) var config: RunnerConfig
  /// launchd keeps the runner up: it runs now and starts at login.
  private(set) var startsAtLogin = false
  /// What the last action said, or why it did not work.
  private(set) var notice: String?
  /// A command of the runner is running: one at a time.
  var busy: Bool { turn.busy }

  private let turn = OneAtATime()
  private let program: RunnerProgram?
  private let statusStore: StatusStore
  private let configStore: ConfigStore
  private let launchd: Launchd
  /// Made when it is first opened, and kept.
  @ObservationIgnored private var settings: SettingsWindow?
  @ObservationIgnored private var agents: AgentsWindow?
  @ObservationIgnored private var newProject: NewProjectWindow?

  init() {
    let info = (Bundle.main.infoDictionary ?? [:]).compactMapValues { $0 as? String }
    let home = RunnerProgram.home(environment: ProcessInfo.processInfo.environment, info: info)
    program = RunnerProgram(info: info, home: home)
    statusStore = StatusStore(home: home)
    configStore = ConfigStore(home: home)
    launchd = Launchd(program: program)
    config = configStore.read()
    if program == nil { notice = CommandFailed.noProgram.message }

    // For as long as the app runs.
    Task { for await state in statusStore.states() { took(state) } }
    Task { for await config in configStore.configs() { self.config = config } }
  }

  var canStartCommand: Bool { program != nil && !busy }

  private func took(_ new: RunnerState) {
    let lostSignIn = new.needsSignIn && !state.needsSignIn
    state = new
    if lostSignIn { notifySignIn() }
    Task { startsAtLogin = await launchd.isLoaded() }
  }

  // MARK: What the menu does

  func openPlanDesk() {
    guard let address = URL(string: state.status?.server ?? config.server) else { return }
    NSWorkspace.shared.open(address)
  }

  func setPaused(_ paused: Bool) {
    change { try configStore.setPaused(paused) }
  }

  func setMaximumTasks(_ count: Int) {
    change { try configStore.setMaxActiveTasks(count) }
  }

  func signIn() {
    start(.login, saying: "Signing in: finish it in the browser that opens.")
  }

  func addRepository() {
    guard let folder = chooseRepository() else { return }
    start(.add(path: folder.path), saying: "Adding \(folder.lastPathComponent)…")
  }

  func openSettings() {
    let window = settings ?? SettingsWindow(app: self)
    settings = window
    window.show()
  }

  /// The New project window: a folder with git, README.md and PROMPT.md, served by the runner.
  func openNewProject() {
    let served = configStore.repositoryFolders()
    let window = newProject ?? NewProjectWindow(app: self, location: NewProjectWindow.location(served: served))
    newProject = window
    window.show()
  }

  /// A project was made: the settings window's list of repositories has it at once.
  func projectCreated() {
    settings?.reload()
  }

  /// The Agents window, at the task's newest run when one is named.
  func openAgents(task: Int? = nil) {
    let window = agents ?? AgentsWindow(app: self, logs: statusStore.home.appending(path: "logs"))
    agents = window
    window.show(task: task)
  }

  func setStartsAtLogin(_ on: Bool) {
    start(on ? .install : .uninstall, saying: on ? "Starting the runner…" : "Stopping the runner…")
  }

  func quit() {
    Task {
      // Changes in the settings window that are not saved: it asks first, as when it is closed.
      guard await settings?.mayClose() ?? true else { return }
      NSApplication.shared.terminate(nil)
    }
  }

  // MARK: What the menu and the settings window share

  /// Runs one command of the runner; one at a time for the menu and the window together.
  @discardableResult
  func run(_ command: RunnerCommand) async throws -> [String] {
    try await turn.run(command) { try await output(of: $0) }
  }

  /// The folder chosen in the "Add repository" panel; nil when the panel was cancelled.
  func chooseRepository() -> URL? {
    let panel = NSOpenPanel()
    panel.canChooseDirectories = true
    panel.canChooseFiles = false
    panel.allowsMultipleSelection = false
    panel.message = "Choose a git repository. The runner then does the tasks of its Plan desk project on this Mac."
    panel.prompt = "Add"
    // Without a Dock icon the app is not in front by itself, and the panel would open behind.
    NSApplication.shared.activate()
    return panel.runModal() == .OK ? panel.url : nil
  }

  // MARK: How

  /// Sets a value in the config file. The runner reads the file again by itself.
  private func change(_ edit: () throws -> Void) {
    do {
      try edit()
      config = configStore.read()
      notice = nil
    } catch {
      notice = error.localizedDescription
    }
  }

  /// Starts one of the runner's commands and shows what came of it.
  private func start(_ command: RunnerCommand, saying progress: String) {
    guard !busy else { return }
    notice = progress
    Task {
      do {
        notice = command.summary(of: try await run(command))
      } catch {
        notice = error.localizedDescription
      }
      startsAtLogin = await launchd.isLoaded()
    }
  }

  private func output(of command: RunnerCommand) async throws -> [String] {
    switch command {
    case .install:
      return try await launchd.load()
    case .uninstall:
      return try await launchd.unload()
    case .login, .add, .config, .set, .remove, .names, .newProject:
      guard let program else { throw CommandFailed.noProgram }
      return try await program.run(command)
    }
  }

  /// The one notification of this app: the runner starts nothing until somebody signs in again.
  private func notifySignIn() {
    // Started without a bundle (swift run), there is no notification center to ask.
    guard Bundle.main.bundleIdentifier != nil else { return }
    Task {
      let center = UNUserNotificationCenter.current()
      guard (try? await center.requestAuthorization(options: [.alert])) == true else { return }
      let content = UNMutableNotificationContent()
      content.title = "Plan desk: sign in again"
      content.body = "The runner on this Mac is no longer signed in to Plan desk, so it starts nothing. Choose Sign in from the Plan desk menu."
      try? await center.add(UNNotificationRequest(identifier: "sign-in-needed", content: content, trigger: nil))
    }
  }
}
