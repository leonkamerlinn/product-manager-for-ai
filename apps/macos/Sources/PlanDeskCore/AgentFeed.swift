import Foundation

/// One line of a run's feed, as the runner writes it (`runner/feed.ts`, `runner/watch.ts`).
public struct AgentEntry: Decodable, Equatable, Sendable {
  public enum Kind: String, Decodable, Sendable {
    case run, thinking, text, tool, edit, result, gate
  }

  public var seq: Int
  public var at: Date
  public var kind: Kind
  public var data: Fields

  /// Every field of every kind; each kind fills its own.
  public struct Fields: Decodable, Equatable, Sendable {
    // thinking, text, result, gate
    public var text: String?
    // tool, edit, result
    public var toolID: String?
    public var name: String?
    public var summary: String?
    // edit
    public var file: String?
    public var diff: String?
    public var added: Int?
    public var removed: Int?
    // result
    public var ok: Bool?
    public var image: Bool?
    // gate
    public var passed: Bool?
    /// The text was longer than the runner keeps.
    public var cut: Bool?
    // run
    public var phase: String?
    public var step: String?
    public var profile: String?
    public var model: String?
    public var effort: String?
    public var resumed: Bool?
    public var outcome: String?
    public var detail: String?
    public var durationMS: Double?
    public var costUSD: Double?
    public var tokens: Int?
    public var taskID: Int?
    public var title: String?
    public var project: String?
    public var taskURL: String?
    public var worktree: String?
    public var branch: String?
    public var base: String?

    enum CodingKeys: String, CodingKey {
      case text, name, summary, file, diff, added, removed, ok, image, passed, cut
      case phase, step, profile, model, effort, resumed, outcome, detail, tokens, title, project, worktree, branch, base
      case toolID = "id"
      case durationMS = "duration_ms"
      case costUSD = "cost_usd"
      case taskID = "task_id"
      case taskURL = "task_url"
    }
  }
}

extension JSONDecoder {
  /// For the runner's files: times as JavaScript writes them, with milliseconds or without.
  static var runner: JSONDecoder {
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .custom { decoder in
      let text = try decoder.singleValueContainer().decode(String.self)
      if let date = try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(text) { return date }
      return try Date.ISO8601FormatStyle().parse(text)
    }
    return decoder
  }
}

/// Reads a feed file as it grows: each call gives the whole lines written since the last one. A
/// line still being written waits for the next call; a line that does not decode is skipped.
public struct FeedTail: Sendable {
  public let url: URL
  private var offset: UInt64 = 0
  private var fileNumber: UInt64?

  public init(url: URL) {
    self.url = url
  }

  /// The new entries. `startedOver`: the file was replaced or shrank, and was read from its start.
  public mutating func read() -> (entries: [AgentEntry], startedOver: Bool) {
    guard let attributes = try? FileManager.default.attributesOfItem(atPath: url.path) else { return ([], false) }
    let size = (attributes[.size] as? NSNumber)?.uint64Value ?? 0
    let number = (attributes[.systemFileNumber] as? NSNumber)?.uint64Value
    var startedOver = false
    if let known = fileNumber, known != number || size < offset {
      offset = 0
      startedOver = true
    }
    fileNumber = number
    guard size > offset, let handle = try? FileHandle(forReadingFrom: url) else { return ([], startedOver) }
    defer { try? handle.close() }
    guard (try? handle.seek(toOffset: offset)) != nil, let data = try? handle.readToEnd(), let last = data.lastIndex(of: 0x0A) else {
      return ([], startedOver)
    }
    let whole = data[data.startIndex...last]
    offset += UInt64(whole.count)
    let decoder = JSONDecoder.runner
    let entries = whole.split(separator: 0x0A).compactMap { try? decoder.decode(AgentEntry.self, from: Data($0)) }
    return (entries, startedOver)
  }
}

/// A step's key, as the runner's queue names it, in words.
public func stepLabel(_ key: String) -> String {
  if key == "claim" { return "Planning" }
  switch key.split(separator: ":").first.map(String.init) {
  case "plan": return "Revising the plan"
  case "msg": return "Reading your message"
  case "start": return "Starting the build"
  case "build": return "Building"
  case "check": return "Checking your results"
  default: return key
  }
}

/// An MCP tool's own name, without `mcp__<server>__`.
public func toolName(_ name: String) -> String {
  guard name.hasPrefix("mcp__"), let cut = name.dropFirst(5).range(of: "__") else { return name }
  return String(name[cut.upperBound...])
}

/// When the activity list follows the newest entry.
public enum AgentScroll {
  /// How far from the bottom still counts as at it, in points.
  public static let nearBottom: Double = 40

  /// `scrolled`: the list's top moved (you scrolled, or it was scrolled to the end), as opposed to
  /// growing at the bottom. A scroll decides it: following is being at the bottom. New entries do not.
  public static func following(was: Bool, scrolled: Bool, fromBottom: Double) -> Bool {
    scrolled ? fromBottom <= nearBottom : was
  }
}
