import Foundation

/// One of the runner's own commands (`npm run runner -- <command>`). The app changes nothing about
/// sign-ins, repositories or launchd itself: it starts the command that does.
public enum RunnerCommand: Equatable, Sendable {
  case login
  case add(path: String)
  case install
  case uninstall
  /// Prints the settings in use, as JSON (`SettingsReport` reads it).
  case config
  /// Changes settings: `patch` is a JSON merge patch (`SettingsDraft.patch(from:)` makes it).
  case set(patch: String)
  case remove(project: String)
  /// Names for a new project from its description (a file), as JSON.
  case names(descriptionFile: String)
  /// A new project in a new or empty folder, then served; the description is a file, or none.
  case newProject(path: String, descriptionFile: String?)

  var arguments: [String] {
    switch self {
    case .login: ["login"]
    case .add(let path): ["add", path]
    case .install: ["install"]
    case .uninstall: ["uninstall"]
    case .config: ["config"]
    case .set(let patch): ["set", "--json", patch]
    case .remove(let project): ["remove", project]
    case .names(let file): ["names", "--description", file]
    case .newProject(let path, let file): ["new", path] + (file.map { ["--description", $0] } ?? [])
    }
  }

  /// The command only reads: nothing on this Mac is other after it. It does not wait for another
  /// command to end, and none waits for it.
  public var changesNothing: Bool {
    switch self {
    case .config, .names: true
    case .login, .add, .install, .uninstall, .set, .remove, .newProject: false
    }
  }

  /// The one line the menu shows of what a command that went well printed.
  public func summary(of lines: [String]) -> String {
    let said = lines.filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
    return switch self {
    // `add` and `remove` say what they did first; `login` ends with whom it signed in to.
    case .add, .remove, .newProject: said.first ?? "Done."
    case .login: said.last ?? "Done."
    case .install: "The runner starts at login, and runs now."
    case .uninstall: "The runner no longer starts at login."
    case .set: "Saved."
    case .config, .names: "Done."
    }
  }
}

/// A command of the runner, or launchd, did not do what was asked. The message is for the menu.
public struct CommandFailed: Error, Equatable, LocalizedError {
  public var message: String

  public init(message: String) {
    self.message = message
  }

  public var errorDescription: String? { message }

  /// The app was started without the bundle that says where the runner is.
  public static let noProgram = CommandFailed(
    message: "This app was not built with scripts/bundle.sh, so it does not know where the runner is. Use npm run runner in the checkout.")
}

/// Where the runner is on this Mac, and what it is started with. `scripts/bundle.sh` writes this
/// into the app when it builds it: the app and the runner come from the same checkout.
public struct RunnerProgram: Equatable, Sendable {
  public var node: URL
  /// `runner/index.ts` in the checkout.
  public var script: URL
  /// The PATH the runner's commands get: the one of the shell the app was built in. An app started
  /// from the Finder has only the system's folders, and `install` writes its PATH into the LaunchAgent.
  public var path: String?
  /// The runner's folder (PLANDESK_HOME).
  public var home: URL

  public init(node: URL, script: URL, path: String?, home: URL) {
    self.node = node
    self.script = script
    self.path = path
    self.home = home
  }

  /// From the app's Info.plist. Nil when the app was not built by `scripts/bundle.sh`.
  public init?(info: [String: String], home: URL) {
    guard let node = info["PlanDeskNode"], let script = info["PlanDeskRunnerScript"], node.hasPrefix("/"), script.hasPrefix("/") else {
      return nil
    }
    self.init(node: URL(filePath: node), script: URL(filePath: script), path: info["PlanDeskPath"], home: home)
  }

  /// The runner's folder, found as the runner finds it: PLANDESK_HOME, or `~/.plandesk`. In between
  /// comes the folder the app was built for, as an app started from the Finder has no PLANDESK_HOME.
  public static func home(environment: [String: String], info: [String: String], user: URL = FileManager.default.homeDirectoryForCurrentUser) -> URL {
    for given in [environment["PLANDESK_HOME"], info["PlanDeskHome"]] {
      if let folder = given?.trimmingCharacters(in: .whitespaces), !folder.isEmpty { return URL(filePath: folder) }
    }
    return user.appending(path: ".plandesk")
  }

  /// What node is started with, as `npm run runner` starts it.
  public func arguments(for command: RunnerCommand) -> [String] {
    ["--disable-warning=ExperimentalWarning", script.path] + command.arguments
  }

  /// Runs the command to its end and gives the lines it printed. Throws `CommandFailed` with the
  /// last thing it said when it ends with an error.
  @discardableResult
  public func run(_ command: RunnerCommand) async throws -> [String] {
    var environment = ProcessInfo.processInfo.environment
    environment["PLANDESK_HOME"] = home.path
    if let path { environment["PATH"] = path }

    let ended: (code: Int32, lines: [String])
    do {
      ended = try await launch(node, arguments(for: command), environment: environment)
    } catch {
      throw CommandFailed(message: "\(node.path) could not be started (\(error.localizedDescription)). Build the app again with scripts/bundle.sh.")
    }
    guard ended.code == 0 else {
      let said = ended.lines.last { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
      throw CommandFailed(message: said ?? "The runner's command ended with code \(ended.code) and said nothing.")
    }
    return ended.lines
  }
}

/// Whether launchd keeps the runner up, and the two ways to change that.
public struct Launchd: Sendable {
  /// The LaunchAgent's label, as in `runner/launchd.ts`.
  public static let label = "com.plandesk.runner"

  public var launchctl: URL
  public var user: uid_t
  public var program: RunnerProgram?

  public init(launchctl: URL = URL(filePath: "/bin/launchctl"), user: uid_t = getuid(), program: RunnerProgram?) {
    self.launchctl = launchctl
    self.user = user
    self.program = program
  }

  /// launchd has the runner's LaunchAgent loaded: it runs now, is started again when it ends, and
  /// starts at login.
  public func isLoaded() async -> Bool {
    let ended = try? await launch(launchctl, ["print", "gui/\(user)/\(Self.label)"], environment: nil)
    return ended?.code == 0
  }

  /// Starts the runner now and at every login. This is the runner's `install`: it writes the
  /// LaunchAgent (with the paths of this checkout) and loads it.
  @discardableResult
  public func load() async throws -> [String] {
    guard let program else { throw CommandFailed.noProgram }
    return try await program.run(.install)
  }

  /// Stops the runner that launchd keeps up, and no longer starts it at login. This is the runner's
  /// `uninstall`: taking the LaunchAgent out of launchd alone would last only until the next login.
  @discardableResult
  public func unload() async throws -> [String] {
    guard let program else { throw CommandFailed.noProgram }
    return try await program.run(.uninstall)
  }
}

/// Starts a program, reads everything it prints (both streams, in the order written) and waits for
/// its end. Nothing here blocks: the caller's actor is free while the program runs.
private func launch(_ program: URL, _ arguments: [String], environment: [String: String]?) async throws -> (code: Int32, lines: [String]) {
  let process = Process()
  process.executableURL = program
  process.arguments = arguments
  if let environment { process.environment = environment }
  let output = Pipe()
  process.standardOutput = output
  process.standardError = output
  process.standardInput = FileHandle.nullDevice

  let (codes, ended) = AsyncStream.makeStream(of: Int32.self)
  process.terminationHandler = { process in
    ended.yield(process.terminationStatus)
    ended.finish()
  }
  try process.run()
  // The parent's copy of the writing end: while it is open, the reading never ends.
  try? output.fileHandleForWriting.close()

  var lines: [String] = []
  for try await line in output.fileHandleForReading.bytes.lines {
    lines.append(line)
  }
  var code: Int32 = -1
  for await status in codes { code = status }
  return (code, lines)
}
