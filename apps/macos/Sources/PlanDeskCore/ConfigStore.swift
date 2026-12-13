import Foundation

/// The part of the runner's `config.json` this app shows and sets. Everything else in the file is
/// the runner's and its owner's: the app never writes it.
public struct RunnerConfig: Decodable, Equatable, Sendable {
  /// Plan desk's address.
  public var server = "http://127.0.0.1:4317"
  public var maxActiveTasks = 2
  public var paused = false

  public init() {}

  init(server: String, maxActiveTasks: Int, paused: Bool) {
    self.server = server
    self.maxActiveTasks = maxActiveTasks
    self.paused = paused
  }

  enum CodingKeys: String, CodingKey {
    case server
    case maxActiveTasks = "max_active_tasks"
    case paused
  }

  /// A field that is left out, or is of the wrong kind, keeps the runner's default: what is wrong
  /// with the file is the runner's to say (`config_error` in its status).
  public init(from decoder: any Decoder) throws {
    let fields = try decoder.container(keyedBy: CodingKeys.self)
    if let server = try? fields.decode(String.self, forKey: .server) { self.server = server }
    if let maxActiveTasks = try? fields.decode(Int.self, forKey: .maxActiveTasks) { self.maxActiveTasks = maxActiveTasks }
    if let paused = try? fields.decode(Bool.self, forKey: .paused) { self.paused = paused }
  }
}

/// The folders of the repositories the runner serves, from `config.json`: where a new project
/// goes by default. A file that is missing or cannot be read has none.
extension ConfigStore {
  public func repositoryFolders() -> [String] {
    struct Repos: Decodable {
      struct Repo: Decodable { var path: String }
      var repos: [String: Repo]?
    }
    guard let data = try? Data(contentsOf: home.appending(path: "config.json")), let read = try? JSONDecoder().decode(Repos.self, from: data) else { return [] }
    return (read.repos ?? [:]).values.map(\.path).sorted()
  }
}

public enum ConfigError: Error, Equatable, LocalizedError {
  /// The file is there and is not a JSON object the app can change one value of.
  case unreadable(file: String)

  public var errorDescription: String? {
    switch self {
    case .unreadable(let file): "\(file) cannot be read as a config, so it was left as it is. Put it right by hand."
    }
  }
}

/// Reads the runner's config file and sets single values in it.
public struct ConfigStore: Sendable {
  /// What the menu offers for "Maximum tasks at once". (The runner itself takes up to 64.)
  public static let maximumTasks = 1...8

  /// What a picker of "tasks at once" offers: 1 to 8, and `current` when somebody set more by hand.
  public static func taskChoices(with current: Int) -> [Int] {
    let offered = Array(maximumTasks)
    return offered.contains(current) ? offered : offered + [current]
  }

  /// The runner's folder: `~/.plandesk`, or `PLANDESK_HOME`.
  public let home: URL

  public init(home: URL) {
    self.home = home
  }

  public var file: URL { home.appending(path: "config.json") }

  /// What the file says now; the runner's defaults when there is none or it cannot be read.
  public func read() -> RunnerConfig {
    guard let data = try? Data(contentsOf: file), let config = try? JSONDecoder().decode(RunnerConfig.self, from: data) else {
      return RunnerConfig()
    }
    return config
  }

  /// The config now, and then each change of it.
  public func configs(every interval: Duration = .seconds(2)) -> AsyncStream<RunnerConfig> {
    changes(every: interval) { read() }
  }

  /// A paused runner starts nothing; what runs goes on.
  public func setPaused(_ paused: Bool) throws {
    try set("paused", to: paused ? "true" : "false")
  }

  /// Sets how many tasks run at once, kept within what the menu offers. Returns what was set.
  @discardableResult
  public func setMaxActiveTasks(_ count: Int) throws -> Int {
    let kept = min(max(count, Self.maximumTasks.lowerBound), Self.maximumTasks.upperBound)
    try set("max_active_tasks", to: String(kept))
    return kept
  }

  /// Changes one value in the file's text and nothing else, then puts the new text in the file's
  /// place by a rename: the runner watches the folder and never sees half a file.
  private func set(_ key: String, to value: String) throws {
    var text = "{}\n"
    if FileManager.default.fileExists(atPath: file.path) {
      guard let data = try? Data(contentsOf: file), let read = String(data: data, encoding: .utf8) else {
        throw ConfigError.unreadable(file: file.path)
      }
      text = read
    }
    guard let changed = JSONText.setting(key, to: value, in: text) else {
      throw ConfigError.unreadable(file: file.path)
    }
    try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
    try Data(changed.utf8).write(to: file, options: .atomic)
  }
}

/// A change to the text of a JSON object that leaves every other byte as it was: the keys this app
/// does not know, their order and the layout are their writer's.
enum JSONText {
  /// `text` with the top-level `key` set to `value` (itself JSON): replaced where it is, or added
  /// after the last key. Nil when `text` is not a JSON object, has the key twice, or would not come
  /// out as the same object with only that value changed.
  static func setting(_ key: String, to value: String, in text: String) -> String? {
    guard let before = object(text), let wanted = try? JSONSerialization.jsonObject(with: Data(value.utf8), options: .fragmentsAllowed) else {
      return nil
    }
    var scan = Scan(bytes: Array(text.utf8))
    guard let members = scan.members() else { return nil }
    let named = members.filter { $0.key == key }
    var bytes = scan.bytes

    if let member = named.first {
      guard named.count == 1 else { return nil }
      bytes.replaceSubrange(member.value, with: Array(value.utf8))
    } else if let last = members.last, let first = members.first {
      // Laid out as the keys before it: on a line of its own when they are.
      let gap = Array(bytes[(scan.open + 1)..<first.start])
      let colon = gap.isEmpty ? ":" : ": "
      bytes.insert(contentsOf: Array(",".utf8) + gap + Array("\"\(key)\"\(colon)\(value)".utf8), at: last.value.upperBound)
    } else {
      bytes.replaceSubrange((scan.open + 1)..<scan.close, with: Array("\n  \"\(key)\": \(value)\n".utf8))
    }

    // The proof that nothing else changed: the new text is the old object with this one value.
    let after = before.merging([key: wanted]) { _, new in new }
    guard let changed = String(bytes: bytes, encoding: .utf8), let now = object(changed), NSDictionary(dictionary: now).isEqual(to: after) else {
      return nil
    }
    return changed
  }

  private static func object(_ text: String) -> [String: Any]? {
    (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any]
  }

  /// Finds where each top-level key and value of an object are. It walks text that is already
  /// known to be JSON, so it only tells strings, nesting and the rest apart.
  private struct Scan {
    struct Member {
      var key: String
      /// Where the key's opening quote is.
      var start: Int
      var value: Range<Int>
    }

    let bytes: [UInt8]
    private var at = 0
    /// Where the object's braces are.
    private(set) var open = 0
    private(set) var close = 0

    init(bytes: [UInt8]) {
      self.bytes = bytes
    }

    private var byte: UInt8? { at < bytes.count ? bytes[at] : nil }

    private mutating func skipSpace() {
      while let byte, byte == UInt8(ascii: " ") || byte == UInt8(ascii: "\n") || byte == UInt8(ascii: "\r") || byte == UInt8(ascii: "\t") {
        at += 1
      }
    }

    private mutating func take(_ wanted: Character) -> Bool {
      guard byte == wanted.asciiValue else { return false }
      at += 1
      return true
    }

    /// Steps over a string, from its opening quote to after its closing one.
    private mutating func string() -> Bool {
      guard take("\"") else { return false }
      while let byte {
        at += byte == UInt8(ascii: "\\") ? 2 : 1
        if byte == UInt8(ascii: "\"") { return true }
      }
      return false
    }

    /// Steps over one value of any kind.
    private mutating func value() -> Bool {
      switch byte {
      case UInt8(ascii: "\""):
        return string()
      case UInt8(ascii: "{"), UInt8(ascii: "["):
        var depth = 0
        while let byte {
          switch byte {
          case UInt8(ascii: "\""):
            guard string() else { return false }
            continue
          case UInt8(ascii: "{"), UInt8(ascii: "["): depth += 1
          case UInt8(ascii: "}"), UInt8(ascii: "]"): depth -= 1
          default: break
          }
          at += 1
          if depth == 0 { return true }
        }
        return false
      default:
        let start = at
        while let byte, !Array(",}] \n\r\t".utf8).contains(byte) { at += 1 }
        return at > start
      }
    }

    mutating func members() -> [Member]? {
      var found: [Member] = []
      skipSpace()
      open = at
      guard take("{") else { return nil }
      skipSpace()
      if byte == UInt8(ascii: "}") {
        close = at
        return found
      }
      while true {
        skipSpace()
        let start = at
        guard string(), let key = try? JSONDecoder().decode(String.self, from: Data(bytes[start..<at])) else { return nil }
        skipSpace()
        guard take(":") else { return nil }
        skipSpace()
        let from = at
        guard value() else { return nil }
        found.append(Member(key: key, start: start, value: from..<at))
        skipSpace()
        if take(",") { continue }
        close = at
        return byte == UInt8(ascii: "}") ? found : nil
      }
    }
  }
}
