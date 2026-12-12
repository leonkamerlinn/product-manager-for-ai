import Foundation

/// The runner's state as it writes it to `status.json`: the whole file, at least every 30 seconds.
/// The fields are those of `RunnerStatus` in `runner/status.ts`.
public struct RunnerStatus: Decodable, Equatable, Sendable {
  public enum Connection: String, Decodable, Sendable {
    case connected
    case reconnecting
    case signInNeeded = "sign_in_needed"
  }

  /// An agent at work on one step of a task.
  public struct Run: Decodable, Equatable, Sendable {
    public var taskID: Int
    public var title: String
    public var project: String
    public var profile: String
    /// The step's key, as in the queue: `claim`, `plan:2`, `build:1`.
    public var step: String
    public var attempt: Int
    public var startedAt: Date
    /// The agent's process id; 0 before it started.
    public var pid: Int

    enum CodingKeys: String, CodingKey {
      case taskID = "task_id"
      case title, project, profile, step, attempt
      case startedAt = "started_at"
      case pid
    }
  }

  /// A step in the queue that did not start, and why.
  public struct Skipped: Decodable, Equatable, Sendable {
    public var taskID: Int
    public var reason: String

    enum CodingKeys: String, CodingKey {
      case taskID = "task_id"
      case reason
    }
  }

  /// One of the CLI's profiles on this Mac.
  public struct Profile: Decodable, Equatable, Sendable {
    public var name: String
    public var ok: Bool
    public var detail: String
    public var limitedUntil: Date?

    enum CodingKeys: String, CodingKey {
      case name, ok, detail
      case limitedUntil = "limited_until"
    }
  }

  public struct Problem: Decodable, Equatable, Sendable {
    public var at: Date
    public var message: String
  }

  /// The version this app reads.
  public static let version = 1
  /// A status older than this is of a runner that no longer runs: it writes one every 30 seconds.
  public static let freshFor: TimeInterval = 90

  public var version: Int
  public var pid: Int
  public var runnerID: String
  public var host: String
  public var runnerVersion: String
  /// Plan desk's address.
  public var server: String
  public var updatedAt: Date
  public var connection: Connection
  /// In words, why it is not connected; empty when it is.
  public var connectionDetail: String
  public var paused: Bool
  public var maxActiveTasks: Int
  public var running: [Run]
  /// Steps in the queue that are not running.
  public var waiting: Int
  public var skipped: [Skipped]
  public var profiles: [Profile]
  /// What is wrong with the config file, when the runner goes on with the last good one.
  public var configError: String?
  public var lastProblem: Problem?

  enum CodingKeys: String, CodingKey {
    case version, pid
    case runnerID = "runner_id"
    case host
    case runnerVersion = "runner_version"
    case server
    case updatedAt = "updated_at"
    case connection
    case connectionDetail = "connection_detail"
    case paused
    case maxActiveTasks = "max_active_tasks"
    case running, waiting, skipped, profiles
    case configError = "config_error"
    case lastProblem = "last_problem"
  }

  /// Reads the text of a status file. Throws on anything that is not one, and on another version.
  public init(json: Data) throws {
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .custom { decoder in
      let text = try decoder.singleValueContainer().decode(String.self)
      // The runner writes times as JavaScript does: with milliseconds.
      if let date = try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(text) { return date }
      return try Date.ISO8601FormatStyle().parse(text)
    }
    self = try decoder.decode(RunnerStatus.self, from: json)
    guard version == Self.version else {
      throw DecodingError.dataCorrupted(.init(codingPath: [CodingKeys.version], debugDescription: "This app reads version \(Self.version) of the status, not \(version)."))
    }
  }

  public func isFresh(at now: Date) -> Bool {
    now.timeIntervalSince(updatedAt) < Self.freshFor
  }
}

/// What the app knows about the runner.
public enum RunnerState: Equatable, Sendable {
  /// No status file, one that cannot be read, or one too old to be of a runner that runs.
  case notRunning
  case running(RunnerStatus)

  public var status: RunnerStatus? {
    if case .running(let status) = self { status } else { nil }
  }

  /// The runner runs, and Plan desk no longer takes its sign-in.
  public var needsSignIn: Bool {
    status?.connection == .signInNeeded
  }
}
