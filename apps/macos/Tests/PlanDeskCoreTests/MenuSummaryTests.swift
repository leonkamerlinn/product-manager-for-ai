import Foundation
import Testing

@testable import PlanDeskCore

@Suite struct MenuSummaryTests {
  let status: RunnerStatus
  let now: Date

  init() throws {
    status = try RunnerStatus(json: fixture("status"))
    now = try time("2026-12-11T10:00:00.000Z")
  }

  func summary(_ state: RunnerState, at moment: Date? = nil) -> MenuSummary {
    MenuSummary(state: state, now: moment ?? now, timeZone: .gmt, locale: Locale(identifier: "en_GB"))
  }

  @Test func `a connected runner shows what it does`() {
    let menu = summary(.running(status))
    #expect(menu.symbol == "list.bullet.clipboard")
    #expect(menu.headline == "Connected to 127.0.0.1:4317")
    #expect(menu.notes == [])
    #expect(menu.running == ["Running (1 of 2)", "#12 Add CSV export (alpha): claim with claude, for 1 min"])
    // Each running line opens the Agents window at its task.
    #expect(menu.runningTasks == [12])
    #expect(menu.waiting == "Waiting: 1")
    #expect(
      menu.profiles == [
        "claude: ok, 2.1.341 (Claude Code)",
        "claude2: not usable: claude is not installed or not on the PATH. (at its usage limit until 14:30)",
      ])
    #expect(menu.lastProblem == "Last problem (1 h ago): The runner stopped trying task #9.")
  }

  @Test func `a runner that is not running shows only that`() {
    let menu = summary(.notRunning)
    #expect(menu == MenuSummary(symbol: "clipboard", headline: "The runner is not running", notes: [], running: [], waiting: nil, profiles: [], lastProblem: nil))
  }

  @Test func `nothing running, nothing waiting, no problem`() {
    var idle = status
    idle.running = []
    idle.waiting = 0
    idle.lastProblem = nil
    idle.server = "https://plan.example.com"
    let menu = summary(.running(idle))
    #expect(menu.headline == "Connected to plan.example.com")
    #expect(menu.running == ["Nothing is running"])
    #expect(menu.waiting == nil)
    #expect(menu.lastProblem == nil)
  }

  @Test func `paused, and a config file that is wrong, are said under the headline`() {
    var paused = status
    paused.paused = true
    paused.configError = "max_active_tasks must be a whole number from 1 to 64."
    let menu = summary(.running(paused))
    #expect(menu.symbol == "pause.circle")
    #expect(menu.headline == "Connected to 127.0.0.1:4317")
    #expect(menu.notes == ["Paused: it starts nothing.", "The config file is wrong, so the last good one is in use: max_active_tasks must be a whole number from 1 to 64."])
  }

  @Test func `a lost connection and a lost sign-in show why`() {
    var lost = status
    lost.connection = .reconnecting
    lost.connectionDetail = "Plan desk could not be reached: connect ECONNREFUSED 127.0.0.1:4317."
    var menu = summary(.running(lost))
    #expect(menu.symbol == "arrow.triangle.2.circlepath")
    #expect(menu.headline == "Reconnecting to 127.0.0.1:4317")
    #expect(menu.notes == ["Plan desk could not be reached: connect ECONNREFUSED 127.0.0.1:4317."])
    #expect(RunnerState.running(lost).needsSignIn == false)

    lost.connection = .signInNeeded
    lost.connectionDetail = "Plan desk no longer accepts this Mac's sign-in (invalid_grant). Sign in again: npm run runner -- login"
    lost.paused = true
    menu = summary(.running(lost))
    #expect(menu.symbol == "exclamationmark.triangle")
    #expect(menu.headline == "Sign-in needed for 127.0.0.1:4317")
    #expect(menu.notes == ["Plan desk no longer accepts this Mac's sign-in (invalid_grant). Sign in again: npm run runner -- login", "Paused: it starts nothing."])
    #expect(RunnerState.running(lost).needsSignIn == true)
    #expect(RunnerState.notRunning.needsSignIn == false)
  }

  @Test func `a limit that is over is no longer shown, and one on a usable profile is`() throws {
    var limited = status
    limited.profiles[0].limitedUntil = try time("2026-12-11T18:05:00.000Z")
    #expect(summary(.running(limited)).profiles[0] == "claude: ok, 2.1.341 (Claude Code) (at its usage limit until 18:05)")

    let later = try time("2026-12-11T14:30:00.000Z")
    #expect(summary(.running(limited), at: later).profiles[1] == "claude2: not usable: claude is not installed or not on the PATH.")
  }

  @Test(
    arguments: [
      (20, "under a minute"), (59.9, "under a minute"), (60, "1 min"), (59 * 60 + 59, "59 min"), (3600, "1 h"),
      (47 * 3600 + 3599, "47 h"), (48 * 3600, "2 d"), (-30, "under a minute"),
    ] as [(Double, String)])
  func `a length of time is said in one unit`(seconds: Double, said: String) {
    #expect(MenuSummary.length(of: seconds) == said)
  }

  @Test func `a long line is cut, and one of several lines becomes one`() {
    var long = status
    long.lastProblem = .init(at: now, message: String(repeating: "word ", count: 60) + "\nsecond line")
    let line = try! #require(summary(.running(long)).lastProblem)
    #expect(line.count == MenuSummary.lineLimit)
    #expect(line.hasSuffix("…"))
    #expect(!line.contains("\n"))
    #expect(MenuSummary.line("a\n  b\tc") == "a b c")
    #expect(MenuSummary.line("short") == "short")
  }
}
