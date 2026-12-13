import AppKit
import Observation
import PlanDeskCore

/// What the Agents window shows: the runner's runs, the chosen run's feed, and its task's git state.
/// It reads the files the runner writes under `logs/` while the window is open, and nothing else.
@Observable
final class AgentsModel {
  private(set) var runs: [AgentRun] = []
  /// The chosen run's id.
  var selected: String? {
    didSet { if selected != oldValue { chose() } }
  }
  private(set) var entries: [AgentEntry] = []
  private(set) var git: GitSnapshot?
  /// The list follows the newest entry (until you scroll up).
  var following = true
  /// The chosen run's worktree is still on disk (a done task's is removed).
  private(set) var worktreeExists = false
  let editor: (name: String, app: URL)?

  private let logs: URL
  private let runningTasks: () -> Set<Int>
  @ObservationIgnored private var tail: FeedTail?
  @ObservationIgnored private var reads = FeedReads()
  @ObservationIgnored private var gitRead: Date?
  @ObservationIgnored private var loops: [Task<Void, Never>] = []

  init(logs: URL, running: @escaping () -> Set<Int>) {
    self.logs = logs
    runningTasks = running
    editor = Editor.choose { NSWorkspace.shared.urlForApplication(withBundleIdentifier: $0) }
  }

  var run: AgentRun? { runs.first { $0.id == selected } }

  /// Reads while the window is open: the feed every second, the runs every two.
  func start() {
    guard loops.isEmpty else { return }
    loops = [
      Task { [weak self] in
        while !Task.isCancelled {
          await self?.refreshRuns()
          try? await Task.sleep(for: .seconds(2))
        }
      },
      Task { [weak self] in
        while !Task.isCancelled {
          try? await Task.sleep(for: .seconds(1))
          await self?.readFeed()
          await self?.readGit()
        }
      },
    ]
  }

  func stop() {
    loops.forEach { $0.cancel() }
    loops = []
  }

  /// Chooses the task's newest run (a running task in the menu), or keeps the choice, or takes the first run.
  func select(task: Int?) async {
    await refreshRuns()
    if let task, let run = runs.first(where: { $0.taskID == task }) {
      selected = run.id
    } else if selected == nil || run == nil {
      selected = runs.first?.id
    }
  }

  func refreshRuns() async {
    let logs = logs
    let running = runningTasks()
    let fresh = await Self.list(logs: logs, running: running)
    if fresh != runs { runs = fresh }
    if let run { worktreeExists = run.worktree.map { FileManager.default.fileExists(atPath: $0) } ?? false }
  }

  // MARK: What the buttons open

  func openFinder() { open { NSWorkspace.shared.open($0) } }

  func openEditor() {
    guard let editor else { return }
    open { NSWorkspace.shared.open([$0], withApplicationAt: editor.app, configuration: NSWorkspace.OpenConfiguration()) }
  }

  func openTerminal() {
    guard let terminal = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.apple.Terminal") else { return }
    open { NSWorkspace.shared.open([$0], withApplicationAt: terminal, configuration: NSWorkspace.OpenConfiguration()) }
  }

  func openPlanDesk() {
    guard let url = run?.taskURL else { return }
    NSWorkspace.shared.open(url)
  }

  private func open(_ action: (URL) -> Void) {
    guard let path = run?.worktree, FileManager.default.fileExists(atPath: path) else { return }
    action(URL(filePath: path, directoryHint: .isDirectory))
  }

  // MARK: Reading

  private func chose() {
    reads.chose()
    entries = []
    git = nil
    gitRead = nil
    following = true
    tail = run.map { FeedTail(url: $0.feed) }
    worktreeExists = run?.worktree.map { FileManager.default.fileExists(atPath: $0) } ?? false
    Task {
      await readFeed()
      await readGit()
    }
  }

  /// The chosen run's new lines. One read at a time: two from the same place would show every entry twice.
  private func readFeed() async {
    guard tail != nil, let started = reads.begin() else { return }
    let (after, read) = await Self.read(tail!)
    let end = reads.end(started)
    // Chosen another meanwhile: this reading is of the one before, and the new choice is read next.
    if end.apply {
      tail = after
      if read.startedOver {
        entries = read.entries
      } else if !read.entries.isEmpty {
        entries.append(contentsOf: read.entries)
      }
    }
    if end.again { await readFeed() }
  }

  private func readGit() async {
    guard let task = run?.taskID else { return }
    let url = GitSnapshot.url(logs: logs, task: task)
    let changed = (try? FileManager.default.attributesOfItem(atPath: url.path))?[.modificationDate] as? Date
    guard changed != gitRead else { return }
    gitRead = changed
    let chosen = selected
    let snapshot = await Self.snapshot(url)
    if chosen == selected { git = snapshot }
  }

  // Off the main thread: a long run's feed is megabytes.
  @concurrent private static func list(logs: URL, running: Set<Int>) async -> [AgentRun] {
    AgentRuns.list(logs: logs, running: running)
  }

  @concurrent private static func read(_ tail: FeedTail) async -> (FeedTail, (entries: [AgentEntry], startedOver: Bool)) {
    var tail = tail
    let read = tail.read()
    return (tail, read)
  }

  @concurrent private static func snapshot(_ url: URL) async -> GitSnapshot? {
    GitSnapshot.read(url)
  }
}
