import Observation

/// The runner's commands, one at a time: the menu and the settings window share the turn. A
/// command that only reads takes no turn. A sign-in waits for its browser for minutes, and the
/// settings window is to open and show the settings meanwhile.
@MainActor @Observable
public final class OneAtATime {
  /// A command that changes something has the turn.
  public private(set) var busy = false

  public init() {}

  /// Runs `command` with `output`, which gives the lines it printed. Throws `CommandFailed` when
  /// the command changes something and another command has the turn.
  @discardableResult
  public func run(_ command: RunnerCommand, with output: @MainActor (RunnerCommand) async throws -> [String]) async throws -> [String] {
    // Beside another command, and without ending that command's turn when it is over.
    if command.changesNothing { return try await output(command) }
    guard !busy else {
      throw CommandFailed(message: "Another command of the runner is still running. Try again when it is over.")
    }
    busy = true
    defer { busy = false }
    return try await output(command)
  }
}
