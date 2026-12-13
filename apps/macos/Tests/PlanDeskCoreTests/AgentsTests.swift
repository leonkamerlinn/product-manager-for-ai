import Foundation
import Testing

@testable import PlanDeskCore

/// A fixture by its full name (the runner's tests write them: tests/runner-feed-file.test.ts).
private func fixtureURL(_ name: String, _ ext: String) throws -> URL {
  try #require(Bundle.module.url(forResource: name, withExtension: ext, subdirectory: "Fixtures"))
}

/// A feed file as the runner writes it: one JSON line per entry.
private func feedLine(_ seq: Int, _ kind: String, _ data: String, at: String = "2026-12-13T10:00:00.000Z") -> String {
  #"{"seq":\#(seq),"at":"\#(at)","kind":"\#(kind)","data":\#(data)}"# + "\n"
}

private func start(task: Int, step: String = "build:1", at: String) -> String {
  feedLine(1, "run", #"{"phase":"start","step":"\#(step)","profile":"claude2","model":null,"effort":null,"resumed":false,"task_id":\#(task),"title":"Task \#(task)","project":"shop","task_url":"https://desk.example/#/t/\#(task)","worktree":"/w/task-\#(task)","branch":"pm/\#(task)","base":"origin/main"}"#, at: at)
}

private let end = feedLine(9, "run", #"{"phase":"end","outcome":"ok","detail":null,"duration_ms":1000,"cost_usd":0.1,"tokens":10}"#, at: "2026-12-13T11:00:00.000Z")

struct AgentsTests {
  @Test func `the feed fixture decodes, every kind and the run's facts`() throws {
    var tail = FeedTail(url: try fixtureURL("feed", "jsonl"))
    let entries = tail.read().entries
    #expect(entries.map(\.kind) == [.run, .thinking, .text, .tool, .result, .edit, .result, .gate, .run])
    let first = entries[0].data
    #expect(first.phase == "start")
    #expect(first.taskID == 33)
    #expect(first.title == "Tooling: one npm run check")
    #expect(first.taskURL == "https://desk.example/#/t/33")
    #expect(first.worktree == "/Users/me/.plandesk/worktrees/private-transfer-dubrovnik/task-33")
    #expect(first.resumed == true)
    // The line separator the runner escaped comes back as itself.
    #expect(entries[2].data.text == "Ändern: \"check\" script\u{2028}next line")
    #expect(entries[5].data.diff == #"+    "check": "npm run build""#)
    #expect(entries[5].data.added == 1)
    #expect(entries[6].data.ok == false && entries[6].data.cut == true)
    #expect(entries[7].data.passed == false)
    #expect(entries[8].data.outcome == "ok" && entries[8].data.costUSD == 0.42 && entries[8].data.durationMS == 480000)
    #expect(entries[1].at == (try time("2026-12-13T10:00:01.000Z")))
  }

  @Test func `the git fixture decodes`() throws {
    let snapshot = try #require(GitSnapshot.read(try fixtureURL("git", "json")))
    #expect(snapshot.branch == "pm/33-tooling-one-npm-run-check")
    #expect(snapshot.ahead == 2 && snapshot.behind == 1)
    #expect(snapshot.commits.first?.subject == "Add npm run check")
    #expect(snapshot.files.map(\.path) == ["package.json", "docs/ü \"q\".md", "logo.png"])
    #expect(snapshot.files[1].uncommitted && snapshot.files[1].cut && snapshot.files[1].diff == nil)
    #expect(snapshot.files[2].binary && snapshot.files[2].added == nil)
    #expect(snapshot.uncommitted == 2 && snapshot.cut)
    #expect(GitSnapshot.read(URL(filePath: "/no/such/git.json")) == nil)
  }

  @Test func `a feed is read line by line as it grows, never half a line`() throws {
    let folder = try Folder()
    let url = folder.file("r.feed.jsonl")
    var tail = FeedTail(url: url)
    #expect(tail.read().entries.isEmpty, "no file yet")

    let line = feedLine(1, "text", #"{"text":"one"}"#)
    try Data(line.prefix(20).utf8).write(to: url)
    #expect(tail.read().entries.isEmpty, "half a line is not an entry")

    let handle = try FileHandle(forWritingTo: url)
    try handle.seekToEnd()
    try handle.write(contentsOf: Data(line.dropFirst(20).utf8))
    try handle.write(contentsOf: Data(feedLine(2, "text", #"{"text":"two"}"#).utf8))
    try handle.write(contentsOf: Data("not json\n".utf8))
    try handle.close()
    #expect(tail.read().entries.map(\.data.text) == ["one", "two"], "a line that does not decode is skipped")
    #expect(tail.read().entries.isEmpty, "only new lines on the next read")

    // Replaced (a new file under the name): read from its start.
    try folder.write(feedLine(1, "text", #"{"text":"again"}"#), to: "other")
    _ = try FileManager.default.replaceItemAt(url, withItemAt: folder.file("other"))
    let again = tail.read()
    #expect(again.startedOver)
    #expect(again.entries.map(\.data.text) == ["again"])
  }

  @Test func `runs are listed running first, then newest, with what their first and last lines say`() throws {
    let folder = try Folder()
    func feed(task: Int, run: String, _ text: String) throws {
      let dir = folder.url.appending(path: "task-\(task)")
      try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
      try Data(text.utf8).write(to: dir.appending(path: "\(run).feed.jsonl"))
    }
    try feed(task: 7, run: "20261213-090000-000-claim", start(task: 7, step: "claim", at: "2026-12-13T09:00:00.000Z") + end)
    try feed(task: 7, run: "20261213-100000-000-build-1", start(task: 7, at: "2026-12-13T10:00:00.000Z"))
    try feed(task: 8, run: "20261213-080000-000-claim", start(task: 8, step: "claim", at: "2026-12-13T08:00:00.000Z"))
    try feed(task: 9, run: "20261213-110000-000-claim", start(task: 9, step: "claim", at: "2026-12-13T11:00:00.000Z") + end)
    // Not a feed: the CLI's own log.
    try Data("{}\n".utf8).write(to: folder.url.appending(path: "task-9/20261213-110000-000-claim.jsonl"))

    let runs = AgentRuns.list(logs: folder.url, running: [7, 8])
    #expect(runs.map(\.id) == ["20261213-100000-000-build-1", "20261213-080000-000-claim", "20261213-110000-000-claim", "20261213-090000-000-claim"])
    #expect(runs.map(\.running) == [true, true, false, false])
    let building = runs[0]
    #expect(building.taskID == 7 && building.title == "Task 7" && building.step == "build:1" && building.profile == "claude2")
    #expect(building.taskURL == URL(string: "https://desk.example/#/t/7"))
    #expect(building.worktree == "/w/task-7" && building.endedAt == nil && building.outcome == nil)
    #expect(runs[3].outcome == "ok" && runs[3].endedAt != nil)

    // A run without an end whose task no longer runs (the runner was killed) is not running.
    #expect(AgentRuns.list(logs: folder.url, running: []).allSatisfy { !$0.running })
    #expect(AgentRuns.list(logs: folder.url, running: [7], limit: 1).map(\.id) == ["20261213-100000-000-build-1", "20261213-110000-000-claim"])
    #expect(AgentRuns.list(logs: folder.url.appending(path: "nothing"), running: []).isEmpty)
  }

  @Test func `a diff is read line by line, git's own header left out`() {
    let rows = diffRows("diff --git a/x b/x\nindex 1..2\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n same\n-old\n+new\n")
    #expect(rows.map(\.kind) == [.hunk, .ctx, .del, .add])
    #expect(rows[2].text == "-old")
    #expect(diffRows("-a\n+b").map(\.kind) == [.del, .add])
    #expect(diffRows("").isEmpty)
  }

  @Test func `a step's key in words`() {
    #expect(stepLabel("claim") == "Planning")
    #expect(stepLabel("plan:2") == "Revising the plan")
    #expect(stepLabel("msg:41") == "Reading your message")
    #expect(stepLabel("start:3") == "Starting the build")
    #expect(stepLabel("build:3") == "Building")
    #expect(stepLabel("check:12") == "Checking your results")
    #expect(stepLabel("something") == "something")
  }

  @Test func `the editor is Cursor when it is there, else VS Code, else none`() {
    let cursor = URL(filePath: "/Applications/Cursor.app")
    let code = URL(filePath: "/Applications/Visual Studio Code.app")
    #expect(Editor.choose { $0 == Editor.cursor ? cursor : $0 == Editor.vsCode ? code : nil }?.app == cursor)
    #expect(Editor.choose { $0 == Editor.vsCode ? code : nil }?.name == "VS Code")
    #expect(Editor.choose { _ in nil } == nil)
  }

  @Test func `an MCP tool is named without its server`() {
    #expect(toolName("mcp__pm__report_progress") == "report_progress")
    #expect(toolName("mcp__plugin_x_y__deep__thing") == "deep__thing")
    #expect(toolName("Bash") == "Bash")
  }

  @Test func `the activity follows the newest entry until you scroll up, and again once you are back at the bottom`() {
    // New entries (the content grows, the top stays): following does not change.
    #expect(AgentScroll.following(was: true, scrolled: false, grewByEntries: true, fromBottom: 500))
    #expect(!AgentScroll.following(was: false, scrolled: false, grewByEntries: true, fromBottom: 0))
    // A scroll: following is whether it ended at the bottom.
    #expect(!AgentScroll.following(was: true, scrolled: true, grewByEntries: false, fromBottom: 300))
    #expect(AgentScroll.following(was: false, scrolled: true, grewByEntries: false, fromBottom: 30))
  }

  @Test func `one read of the feed at a time, and none that lands on another choice`() {
    var reads = FeedReads()
    let first = reads.begin()
    #expect(first == 0)
    #expect(reads.begin() == nil, "a read is in flight: none starts beside it")
    reads.chose()
    let ended = reads.end(first!)
    #expect(!ended.apply, "it was of the run chosen before")
    #expect(ended.again, "one more read for the new choice")
    let second = reads.begin()
    #expect(second == 1)
    #expect(reads.end(second!) == (apply: true, again: false))
  }

  @Test func `a long text folds even on one line`() {
    #expect(!AgentText.folds("short", cut: false))
    #expect(AgentText.folds("one\ntwo", cut: false))
    #expect(AgentText.folds(String(repeating: "x", count: 400), cut: false))
    #expect(AgentText.folds("x", cut: true))
  }

  @Test func `a run's end says how it went and why`() throws {
    let entries = FeedTail.decode(#"{"seq":9,"at":"2026-12-13T11:00:00.000Z","kind":"run","data":{"phase":"end","outcome":"failed","detail":"The claude CLI ended early (exit code 1).","duration_ms":125000,"cost_usd":0.4213,"tokens":52000}}"#)
    let end = try #require(entries.first)
    #expect(AgentText.ending(end.data) == "Failed after 2 min: The claude CLI ended early (exit code 1). · $0.42 · 52,000 tokens")
    var ok = end.data
    ok.outcome = "ok"
    ok.detail = nil
    ok.costUSD = nil
    ok.tokens = nil
    #expect(AgentText.ending(ok) == "Done after 2 min")
    // Only the start: nothing to show yet.
    let start = FeedTail.decode(#"{"seq":1,"at":"2026-12-13T10:00:00.000Z","kind":"run","data":{"phase":"start","step":"claim"}}"#)
    #expect(AgentText.shown(start).isEmpty)
    #expect(AgentText.shown(start + entries).count == 1)
  }

  @Test func `opening an output leaves follow when the end is no longer in view`() {
    // The content grew with no new entry (you opened a row): follow only while the end is still near.
    #expect(!AgentScroll.following(was: true, scrolled: false, grewByEntries: false, fromBottom: 400))
    #expect(AgentScroll.following(was: true, scrolled: false, grewByEntries: false, fromBottom: 10))
    // New entries: following does not change.
    #expect(AgentScroll.following(was: true, scrolled: false, grewByEntries: true, fromBottom: 400))
  }
}
