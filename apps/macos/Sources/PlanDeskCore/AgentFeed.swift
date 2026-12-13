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
    return (Self.decode(Data(whole)), startedOver)
  }

  /// The entries of whole lines of a feed; a line that does not decode is skipped.
  public static func decode(_ lines: Data) -> [AgentEntry] {
    let decoder = JSONDecoder.runner
    return lines.split(separator: 0x0A).compactMap { try? decoder.decode(AgentEntry.self, from: Data($0)) }
  }

  public static func decode(_ lines: String) -> [AgentEntry] {
    decode(Data(lines.utf8))
  }
}

/// One read of the chosen run's feed at a time, and none that lands on another choice: two reads
/// from the same place would show every entry twice.
public struct FeedReads: Sendable {
  public private(set) var generation = 0
  private var reading = false
  private var again = false

  public init() {}

  /// Another run was chosen: a read in flight is of the one before.
  public mutating func chose() {
    generation += 1
  }

  /// The generation a read may start for now; nil while one is in flight (it reads once more after).
  public mutating func begin() -> Int? {
    if reading {
      again = true
      return nil
    }
    reading = true
    return generation
  }

  /// A read that began at `started` is over. `apply`: its entries are of the run chosen now.
  /// `again`: something asked to read meanwhile, so read once more.
  public mutating func end(_ started: Int) -> (apply: Bool, again: Bool) {
    reading = false
    let more = again || started != generation
    again = false
    return (started == generation, more)
  }
}

/// How the activity shows an entry's text, and a run's end.
public enum AgentText {
  /// A text longer than this on one line folds too.
  public static let foldAt = 300

  /// The text folds under its first line: it has more lines, is long, or was cut.
  public static func folds(_ text: String, cut: Bool) -> Bool {
    cut || text.contains("\n") || text.count > foldAt
  }

  /// The entries that are rows: all but the run's start (its facts are the header).
  public static func shown(_ entries: [AgentEntry]) -> [AgentEntry] {
    entries.filter { !($0.kind == .run && $0.data.phase == "start") }
  }

  /// A run's end in words: how it ended, how long it took, why when it failed, what it cost.
  public static func ending(_ end: AgentEntry.Fields) -> String {
    let how =
      switch end.outcome {
      case "ok": "Done"
      case "failed": "Failed"
      case "stopped": "Stopped"
      case "limit": "Stopped at a usage limit"
      default: "Ended"
      }
    var text = how
    // In the menu's words for a length of time, whatever the Mac's language.
    if let ms = end.durationMS { text += " after " + MenuSummary.length(of: ms / 1000) }
    if let detail = end.detail, !detail.isEmpty { text += ": \(detail)" }
    var parts = [text]
    if let cost = end.costUSD { parts.append(String(format: "$%.2f", cost)) }
    if let tokens = end.tokens { parts.append("\(tokens.formatted(.number.locale(Locale(identifier: "en_US")))) tokens") }
    return parts.joined(separator: " · ")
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

  /// `scrolled`: the list's top moved (you scrolled, or it was scrolled to the end). Else the list
  /// grew: by new entries (`grewByEntries`), which do not change it, or by a row you opened, which
  /// leaves follow once the end is out of view (the next entry would pull you away from it).
  public static func following(was: Bool, scrolled: Bool, grewByEntries: Bool, fromBottom: Double) -> Bool {
    if scrolled { return fromBottom <= nearBottom }
    if grewByEntries { return was }
    return was && fromBottom <= nearBottom
  }
}
