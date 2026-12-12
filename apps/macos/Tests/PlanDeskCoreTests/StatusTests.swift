import Foundation
import Testing

@testable import PlanDeskCore

@Suite struct StatusTests {
  let home = try! Folder()

  @Test func `decodes a status file written by the runner`() throws {
    let status = try RunnerStatus(json: fixture("status"))

    #expect(status.version == 1)
    #expect(status.pid == 4242)
    #expect(status.runnerID == "runner-test-0001")
    #expect(status.host == "test-mac")
    #expect(status.runnerVersion == "0.1.0")
    #expect(status.server == "http://127.0.0.1:4317")
    #expect(status.updatedAt == (try time("2026-12-11T10:00:00.000Z")))
    #expect(status.connection == .connected)
    #expect(status.connectionDetail == "")
    #expect(status.paused == false)
    #expect(status.maxActiveTasks == 2)
    #expect(
      status.running == [
        .init(
          taskID: 12, title: "Add CSV export", project: "alpha", profile: "claude", step: "claim", attempt: 1,
          startedAt: try time("2026-12-11T09:59:00.000Z"), pid: 4250)
      ])
    #expect(status.waiting == 1)
    #expect(status.skipped == [.init(taskID: 13, reason: "Waits for a free place: 1 tasks run at once.")])
    #expect(
      status.profiles == [
        .init(name: "claude", ok: true, detail: "2.1.341 (Claude Code)", limitedUntil: nil),
        .init(
          name: "claude2", ok: false, detail: "claude is not installed or not on the PATH.",
          limitedUntil: try time("2026-12-11T14:30:00.000Z")),
      ])
    #expect(status.configError == nil)
    #expect(
      status.lastProblem == .init(at: try time("2026-12-11T09:00:00.000Z"), message: "The runner stopped trying task #9."))
  }

  @Test(arguments: ["connected", "reconnecting", "sign_in_needed"])
  func `reads each connection the runner writes`(written: String) throws {
    let text = try #require(String(data: fixture("status"), encoding: .utf8))
      .replacingOccurrences(of: #""connection": "connected""#, with: #""connection": "\#(written)""#)
    let status = try RunnerStatus(json: Data(text.utf8))
    #expect(status.connection.rawValue == written)
    #expect(RunnerState.running(status).needsSignIn == (written == "sign_in_needed"))
  }

  @Test func `a status older than 90 seconds reads as not running`() throws {
    try fixture("status").write(to: home.file("status.json"))
    let store = StatusStore(home: home.url)
    let written = try time("2026-12-11T10:00:00.000Z")
    let status = try RunnerStatus(json: fixture("status"))

    #expect(store.read(now: written) == .running(status))
    #expect(store.read(now: written.addingTimeInterval(89.999)) == .running(status))
    #expect(store.read(now: written.addingTimeInterval(90)) == .notRunning)
    #expect(store.read(now: written.addingTimeInterval(3600)) == .notRunning)
  }

  @Test func `a missing or broken file is an empty state, not a crash`() throws {
    let written = try time("2026-12-11T10:00:00.000Z")

    // No folder at all: the runner was never started on this Mac.
    let nowhere = StatusStore(home: home.file("not-there"))
    #expect(nowhere.read(now: written) == .notRunning)
    #expect(ConfigStore(home: home.file("not-there")).read() == RunnerConfig())
    #expect(RunnerConfig() == RunnerConfig(server: "http://127.0.0.1:4317", maxActiveTasks: 2, paused: false))

    // No file: the runner stopped and took its status with it.
    let store = StatusStore(home: home.url)
    #expect(store.read(now: written) == .notRunning)

    for broken in [#"{"version":1,"pid":"#, "", "[]", "null", #"{"version":1}"#, "not json"] {
      try home.write(broken, to: "status.json")
      #expect(store.read(now: written) == .notRunning, "status: \(broken)")
      try home.write(broken, to: "config.json")
      #expect(ConfigStore(home: home.url).read() == RunnerConfig(), "config: \(broken)")
    }

    // A status of another version is not this app's to read.
    let newer = try #require(String(data: fixture("status"), encoding: .utf8))
      .replacingOccurrences(of: #""version": 1"#, with: #""version": 2"#)
    try home.write(newer, to: "status.json")
    #expect(store.read(now: written) == .notRunning)

    // A field of the wrong kind in the config gives that field its default; the rest is read.
    try home.write(#"{"paused": "yes", "max_active_tasks": 5, "server": 7}"#, to: "config.json")
    #expect(ConfigStore(home: home.url).read() == RunnerConfig(server: "http://127.0.0.1:4317", maxActiveTasks: 5, paused: false))
  }

  @Test(.timeLimit(.minutes(1)))
  func `the store tells each change of the state once`() async throws {
    let store = StatusStore(home: home.url)
    var states = store.states(every: .milliseconds(20)).makeAsyncIterator()
    #expect(await states.next() == .notRunning)

    // A runner starts: its status is of this moment.
    let now = Date.now.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    let text = try #require(String(data: fixture("status"), encoding: .utf8))
      .replacingOccurrences(of: "2026-12-11T10:00:00.000Z", with: now)
    try home.write(text, to: "status.json")
    let seen = try #require(await states.next())
    #expect(seen.status?.runnerID == "runner-test-0001")

    // It stops: the file goes.
    try FileManager.default.removeItem(at: home.file("status.json"))
    #expect(await states.next() == .notRunning)
  }
}
