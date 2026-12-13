import Foundation

/// The lines of the menu that tell the runner's state. The menu shows them as they are.
public struct MenuSummary: Equatable, Sendable {
  /// A menu does not wrap a line: a longer one is cut.
  static let lineLimit = 120

  /// The SF Symbol in the menu bar.
  public var symbol: String
  public var headline: String
  /// Under the headline: why it is not connected, that it is paused, what is wrong with the config.
  public var notes: [String]
  /// What runs, under a line that counts it.
  public var running: [String]
  /// The task of each running line after the first, in order: a click opens the Agents window at it.
  public var runningTasks: [Int]
  public var waiting: String?
  public var profiles: [String]
  public var lastProblem: String?

  init(symbol: String, headline: String, notes: [String], running: [String], runningTasks: [Int] = [], waiting: String?, profiles: [String], lastProblem: String?) {
    self.symbol = symbol
    self.headline = headline
    self.notes = notes
    self.running = running
    self.runningTasks = runningTasks
    self.waiting = waiting
    self.profiles = profiles
    self.lastProblem = lastProblem
  }

  public init(state: RunnerState, now: Date = .now, timeZone: TimeZone = .current, locale: Locale = .current) {
    guard let status = state.status else {
      self.init(symbol: "clipboard", headline: "The runner is not running", notes: [], running: [], waiting: nil, profiles: [], lastProblem: nil)
      return
    }
    let parts = URLComponents(string: status.server)
    let desk = parts?.host.map { host in parts?.port.map { "\(host):\($0)" } ?? host } ?? status.server

    let (symbol, headline) =
      switch status.connection {
      case .connected: (status.paused ? "pause.circle" : "list.bullet.clipboard", "Connected to \(desk)")
      case .reconnecting: ("arrow.triangle.2.circlepath", "Reconnecting to \(desk)")
      case .signInNeeded: ("exclamationmark.triangle", "Sign-in needed for \(desk)")
      }
    var notes: [String] = []
    if !status.connectionDetail.isEmpty { notes.append(Self.line(status.connectionDetail)) }
    if status.paused { notes.append("Paused: it starts nothing.") }
    if let wrong = status.configError {
      notes.append(Self.line("The config file is wrong, so the last good one is in use: \(wrong)"))
    }

    let running =
      status.running.isEmpty
      ? ["Nothing is running"]
      : ["Running (\(status.running.count) of \(status.maxActiveTasks))"]
        + status.running.map { run in
          Self.line("#\(run.taskID) \(run.title) (\(run.project)): \(run.step) with \(run.profile), for \(Self.length(of: now.timeIntervalSince(run.startedAt)))")
        }
    let waiting = status.waiting > 0 ? "Waiting: \(status.waiting)" : nil

    let clock = Date.FormatStyle(date: .omitted, time: .shortened, locale: locale, timeZone: timeZone)
    let profiles = status.profiles.map { profile in
      let health = profile.ok ? "ok, \(profile.detail)" : "not usable: \(profile.detail)"
      // A limit that is over is the runner's to take off; until it writes again, it is not shown.
      let limit = profile.limitedUntil.flatMap { $0 > now ? " (at its usage limit until \($0.formatted(clock)))" : nil } ?? ""
      return Self.line("\(profile.name): \(health)\(limit)")
    }
    let lastProblem = status.lastProblem.map { problem in
      Self.line("Last problem (\(Self.length(of: now.timeIntervalSince(problem.at))) ago): \(problem.message)")
    }
    self.init(
      symbol: symbol, headline: headline, notes: notes, running: running, runningTasks: status.running.map(\.taskID), waiting: waiting, profiles: profiles,
      lastProblem: lastProblem)
  }

  /// A length of time in the one unit that fits it.
  static func length(of seconds: TimeInterval) -> String {
    let minutes = Int(seconds / 60)
    return switch minutes {
    case ..<1: "under a minute"
    case ..<60: "\(minutes) min"
    case ..<(48 * 60): "\(minutes / 60) h"
    default: "\(minutes / (24 * 60)) d"
    }
  }

  /// Text as one line of a menu: on one line, and no longer than the menu shows well.
  static func line(_ text: String) -> String {
    let one = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    return one.count > lineLimit ? one.prefix(lineLimit - 1) + "…" : one
  }
}
