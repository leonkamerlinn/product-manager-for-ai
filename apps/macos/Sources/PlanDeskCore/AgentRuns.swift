import Foundation

/// A run of the runner's, from its feed file's first and last lines.
public struct AgentRun: Identifiable, Equatable, Sendable {
  /// The run's log name, `20261213-100000-000-build-1`: it starts with when the run began.
  public var id: String
  public var taskID: Int
  public var title: String
  public var project: String
  public var step: String
  public var profile: String
  public var model: String?
  public var startedAt: Date
  public var endedAt: Date?
  /// `ok`, `failed`, `stopped` or `limit`; nil while it goes on, or when it ended without a word.
  public var outcome: String?
  public var taskURL: URL?
  public var worktree: String?
  public var branch: String?
  public var base: String?
  public var feed: URL
  public var running: Bool
}

public enum AgentRuns {
  /// The runs in the runner's `logs` folder: the running ones first, then the `limit` newest
  /// others, each newest first. A run is running when its task is in `running`, it is its task's
  /// newest run, and its feed has no end.
  public static func list(logs: URL, running: Set<Int>, limit: Int = 50) -> [AgentRun] {
    let fm = FileManager.default
    guard let folders = try? fm.contentsOfDirectory(atPath: logs.path) else { return [] }
    var feeds: [(name: String, task: Int, url: URL)] = []
    for folder in folders where folder.hasPrefix("task-") {
      guard let task = Int(folder.dropFirst(5)) else { continue }
      let dir = logs.appending(path: folder)
      for file in (try? fm.contentsOfDirectory(atPath: dir.path)) ?? [] where file.hasSuffix(".feed.jsonl") {
        feeds.append((String(file.dropLast(".feed.jsonl".count)), task, dir.appending(path: file)))
      }
    }
    // A run's name starts with its time, so the names sort the runs without reading them.
    feeds.sort { $0.name > $1.name }

    var seen: Set<Int> = []
    var live: [AgentRun] = []
    var others: [AgentRun] = []
    for feed in feeds {
      let newest = seen.insert(feed.task).inserted
      let mayRun = newest && running.contains(feed.task)
      guard mayRun || others.count < limit, var run = read(feed.url, id: feed.name, task: feed.task) else { continue }
      run.running = mayRun && run.endedAt == nil
      if run.running { live.append(run) } else if others.count < limit { others.append(run) }
    }
    return live + others
  }

  /// The run from its feed's first line (the start) and last line (the end, when there is one).
  static func read(_ url: URL, id: String, task: Int) -> AgentRun? {
    guard let handle = try? FileHandle(forReadingFrom: url) else { return nil }
    defer { try? handle.close() }
    let decoder = JSONDecoder.runner
    guard let head = try? handle.read(upToCount: 64 * 1024), let newline = head.firstIndex(of: 0x0A),
      let first = try? decoder.decode(AgentEntry.self, from: Data(head[head.startIndex..<newline])),
      first.kind == .run, first.data.phase == "start"
    else { return nil }
    let start = first.data
    var run = AgentRun(
      id: id, taskID: start.taskID ?? task, title: start.title ?? "Task \(task)", project: start.project ?? "",
      step: start.step ?? "", profile: start.profile ?? "", model: start.model, startedAt: first.at,
      endedAt: nil, outcome: nil, taskURL: start.taskURL.flatMap(URL.init(string:)), worktree: start.worktree,
      branch: start.branch, base: start.base, feed: url, running: false)
    if let last = lastLine(handle), let entry = try? decoder.decode(AgentEntry.self, from: last), entry.kind == .run, entry.data.phase == "end" {
      run.endedAt = entry.at
      run.outcome = entry.data.outcome
    }
    return run
  }

  /// The file's last whole line: the end of a run is short, so its last 16 KB hold it.
  private static func lastLine(_ handle: FileHandle) -> Data? {
    guard let size = try? handle.seekToEnd(), size > 0 else { return nil }
    let from = size > 16 * 1024 ? size - 16 * 1024 : 0
    guard (try? handle.seek(toOffset: from)) != nil, let tail = try? handle.readToEnd() else { return nil }
    let lines = tail.split(separator: 0x0A)
    // Only a line that ends with a newline is whole.
    guard tail.last == 0x0A, let last = lines.last else { return nil }
    return Data(last)
  }
}
