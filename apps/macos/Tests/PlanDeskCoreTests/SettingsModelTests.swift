import Foundation
import Testing

@testable import PlanDeskCore

/// What `config` prints: the fixture's settings, with a change to their `config` part.
private func printed(_ change: (inout [String: Any]) -> Void = { _ in }) throws -> [String] {
  var report = try #require(try JSONSerialization.jsonObject(with: fixture("config")) as? [String: Any])
  var config = try #require(report["config"] as? [String: Any])
  change(&config)
  report["config"] = config
  let data = try JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys])
  return String(decoding: data, as: UTF8.self).split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
}

/// The runner and the person, for the settings window's model: the runner prints the settings the
/// test gave it, and what was run and what was asked is kept.
@MainActor
private final class Runner {
  /// What `config` prints.
  var settings: [String]
  /// Every command that was run, in order.
  private(set) var ran: [RunnerCommand] = []
  /// The sentence a command is refused with; nil lets it through.
  var refusal: (RunnerCommand) -> String? = { _ in nil }
  /// What happens while a command runs.
  var meanwhile: (RunnerCommand) -> Void = { _ in }
  /// How many agents the runner runs now.
  var agents = 0
  /// Every question the person was asked, and what they answer.
  private(set) var asked: [SettingsModel.Question] = []
  var answer = true
  /// The next reading says when it began, and waits to be let go on. It then gives what the
  /// config said when it began.
  var hold: (began: AsyncStream<Void>.Continuation, goOn: AsyncStream<Void>)?

  init(settings: [String]) {
    self.settings = settings
  }

  func run(_ command: RunnerCommand) async throws -> [String] {
    ran.append(command)
    meanwhile(command)
    if let sentence = refusal(command) { throw CommandFailed(message: sentence) }
    guard command == .config else { return [] }
    let said = settings
    if let hold {
      self.hold = nil
      hold.began.yield()
      for await _ in hold.goOn { break }
    }
    return said
  }

  func model() -> SettingsModel {
    SettingsModel(
      run: { try await self.run($0) },
      agents: { self.agents },
      ask: { question in
        self.asked.append(question)
        return self.answer
      })
  }
}

@MainActor @Suite struct SettingsModelTests {
  private let runner: Runner
  private let model: SettingsModel
  /// What the fixture's config says, as a form.
  private let said: SettingsDraft
  private let broken = "/Users/me/.plandesk/config.json is not valid JSON: Unexpected end of JSON input"

  init() throws {
    runner = Runner(settings: try printed())
    model = runner.model()
    said = SettingsDraft(try SettingsReport(lines: try printed()))
  }

  private func repository(_ name: String) throws -> Int {
    try #require(model.draft?.repositories.firstIndex { $0.name == name })
  }

  // MARK: Reading

  @Test func `reading makes the form what the config says`() async {
    #expect(model.draft == nil)
    #expect(model.problem == nil)

    await model.load()
    #expect(model.draft == said)
    #expect(model.loaded == said)
    #expect(model.modes == ["acceptEdits", "auto", "bypassPermissions", "manual", "dontAsk", "plan"])
    #expect(model.problem == nil)
    #expect(!model.hasChanges)
    #expect(runner.ran == [.config])
  }

  @Test func `with nothing read yet, a reading that fails says why, and the next that works shows the form`() async {
    runner.refusal = { command in command == .config ? self.broken : nil }
    await model.load()
    #expect(model.draft == nil)
    #expect(model.problem == broken)
    #expect(!model.hasChanges)

    // Shown again, or "Try Again".
    runner.refusal = { _ in nil }
    await model.refresh()
    #expect(model.draft == said)
    #expect(model.problem == nil)
  }

  @Test func `a reading that fails leaves the form as it is and says why`() async {
    await model.load()
    model.draft?.longestRun = "60"
    let typed = model.draft
    runner.refusal = { command in command == .config ? self.broken : nil }

    // Revert, with the file broken meanwhile: what was typed is not lost with it.
    await model.revert()
    #expect(model.draft == typed)
    #expect(model.loaded == said)
    #expect(model.problem == broken)
    #expect(model.hasChanges)

    // With nothing typed, the form is not taken away either.
    model.discard()
    await model.refresh()
    #expect(model.draft == said)
    #expect(model.problem == broken)
  }

  @Test func `of two readings at once, the one that began later counts`() async throws {
    await model.load()
    // A reading that takes its time, begun before the config changed.
    let began = AsyncStream<Void>.makeStream()
    let goOn = AsyncStream<Void>.makeStream()
    runner.hold = (began.continuation, goOn.stream)
    let slow = Task { await model.revert() }
    for await _ in began.stream { break }

    runner.settings = try printed { $0["max_active_tasks"] = 8 }
    await model.revert()
    #expect(model.draft?.tasksAtOnce == 8)

    goOn.continuation.yield()
    await slow.value
    #expect(model.draft?.tasksAtOnce == 8)
    #expect(model.loaded?.tasksAtOnce == 8)
    #expect(runner.ran == [.config, .config, .config])
  }

  @Test func `shown again, the window reads again only when nothing waits to be saved`() async throws {
    await model.load()
    runner.settings = try printed { $0["max_active_tasks"] = 8 }

    model.draft?.longestRun = "60"
    await model.refresh()
    #expect(runner.ran == [.config])
    #expect(model.draft?.longestRun == "60")

    // Don't Save: what was read comes back, without another reading.
    model.discard()
    #expect(model.draft == said)
    #expect(runner.ran == [.config])

    await model.refresh()
    #expect(runner.ran == [.config, .config])
    #expect(model.draft?.tasksAtOnce == 8)
  }

  @Test func `Revert reads the config again and drops what was typed`() async throws {
    await model.load()
    model.draft?.longestRun = "60"
    runner.settings = try printed { $0["max_active_tasks"] = 8 }

    await model.revert()
    #expect(model.draft?.longestRun == "90")
    #expect(model.draft?.tasksAtOnce == 8)
    #expect(!model.hasChanges)
  }

  // MARK: Saving

  @Test func `a save sends one set with what was changed, and reads again`() async throws {
    await model.load()
    model.draft?.tasksAtOnce = 5
    #expect(model.hasChanges)
    // The runner writes it, so the next reading says it.
    let after = try printed { $0["max_active_tasks"] = 5 }
    runner.meanwhile = { [runner] command in
      if case .set = command { runner.settings = after }
    }

    #expect(await model.save())
    #expect(runner.ran == [.config, .set(patch: #"{"max_active_tasks":5}"#), .config])
    #expect(runner.asked.isEmpty)
    #expect(model.draft?.tasksAtOnce == 5)
    #expect(model.loaded?.tasksAtOnce == 5)
    #expect(!model.hasChanges)
  }

  @Test func `what is typed while a save runs stays, and still waits to be saved`() async throws {
    await model.load()
    model.draft?.tasksAtOnce = 5
    let after = try printed { $0["max_active_tasks"] = 5 }
    runner.meanwhile = { [runner, model] command in
      guard case .set = command else { return }
      runner.settings = after
      model.draft?.longestRun = "45"
    }

    #expect(await model.save())
    #expect(model.draft?.tasksAtOnce == 5)
    #expect(model.draft?.longestRun == "45")
    #expect(model.loaded?.longestRun == "90")
    #expect(model.hasChanges)
  }

  @Test func `a save the runner refuses keeps the draft under the runner's sentence, until the form is edited`() async {
    await model.load()
    model.draft?.server = "desk.example"
    let sentence = "server must be the address of Plan desk, starting with http:// or https://."
    runner.refusal = { command in
      if case .set = command { return sentence }
      return nil
    }

    #expect(await model.save() == false)
    #expect(model.draft?.server == "desk.example")
    #expect(model.problem == sentence)
    #expect(model.hasChanges)
    #expect(runner.ran == [.config, .set(patch: #"{"server":"desk.example"}"#)])

    // A sentence about what the form no longer says would mislead.
    model.draft?.server = "https://desk.example"
    #expect(model.problem == nil)
  }

  @Test func `a save is a save, even when the reading after it fails`() async {
    await model.load()
    model.draft?.tasksAtOnce = 5
    runner.meanwhile = { [runner, broken] command in
      // Written, and the file broken by another hand right after.
      if case .set = command { runner.refusal = { $0 == .config ? broken : nil } }
    }

    #expect(await model.save())
    #expect(model.draft?.tasksAtOnce == 5)
    #expect(!model.hasChanges)
    #expect(model.problem == broken)
  }

  // MARK: Asking

  @Test func `another Plan desk while agents run is asked first, and "no" sends nothing`() async {
    await model.load()
    model.draft?.server = " https://other.example "
    runner.agents = 2
    runner.answer = false

    #expect(await model.save() == false)
    #expect(runner.asked == [.move(to: "https://other.example", agents: 2)])
    #expect(runner.ran == [.config])
    // It was the person who said no: there is nothing to tell them.
    #expect(model.problem == nil)
    #expect(model.draft?.server == " https://other.example ")

    runner.answer = true
    #expect(await model.save())
    #expect(runner.ran == [.config, .set(patch: #"{"server":"https://other.example"}"#), .config])
  }

  @Test func `with no agent running, or an address that only looks different, nothing is asked`() async {
    await model.load()
    runner.agents = 2
    // The same address with a slash and spaces: nothing to save, so nothing to ask.
    model.draft?.server = " https://desk.example/ "
    #expect(!model.hasChanges)
    #expect(await model.save())
    #expect(runner.asked.isEmpty)
    #expect(runner.ran == [.config])

    runner.agents = 0
    model.draft?.server = "https://other.example"
    #expect(await model.save())
    #expect(runner.asked.isEmpty)
    #expect(runner.ran == [.config, .set(patch: #"{"server":"https://other.example"}"#), .config])
  }

  // MARK: Repositories

  @Test func `removing a repository asks first; then the list is read again and what was typed stays`() async throws {
    await model.load()
    model.draft?.repositories[try repository("shop")].testCommand = "make check"

    runner.answer = false
    await model.remove("notes")
    #expect(runner.asked == [.remove(project: "notes")])
    #expect(runner.ran == [.config])

    runner.answer = true
    let after = try printed { config in
      guard var repos = config["repos"] as? [String: Any] else { return }
      repos["notes"] = nil
      config["repos"] = repos
    }
    runner.meanwhile = { [runner] command in
      if case .remove = command { runner.settings = after }
    }
    await model.remove("notes")
    #expect(runner.ran == [.config, .remove(project: "notes"), .config])
    #expect(model.draft?.repositories.map(\.name) == ["gone", "shop"])
    #expect(model.loaded?.repositories.map(\.name) == ["gone", "shop"])
    // Typed before the remove, and not saved yet.
    #expect(model.draft?.repositories[try repository("shop")].testCommand == "make check")
    #expect(model.hasChanges)
  }

  @Test func `a remove the runner refuses says why, and the form stays as it was`() async {
    await model.load()
    let sentence = #"Task #12 of "shop" is running a step now. Remove the repository when the step is over; pause the runner first if it should start no other step of it."#
    runner.refusal = { command in
      if case .remove = command { return sentence }
      return nil
    }

    await model.remove("shop")
    #expect(model.problem == sentence)
    #expect(model.draft == said)
    #expect(runner.ran == [.config, .remove(project: "shop")])
  }

  @Test func `adding a repository reads the list again and keeps what was typed`() async throws {
    await model.load()
    model.draft?.longestRun = "60"
    let after = try printed { config in
      guard var repos = config["repos"] as? [String: Any] else { return }
      repos["blog"] = ["path": "/Users/me/code/blog"]
      config["repos"] = repos
    }
    runner.meanwhile = { [runner] command in
      if case .add = command { runner.settings = after }
    }

    await model.add(path: "/Users/me/code/blog")
    #expect(runner.ran == [.config, .add(path: "/Users/me/code/blog"), .config])
    #expect(runner.asked.isEmpty)
    #expect(model.draft?.repositories.map(\.name) == ["blog", "gone", "notes", "shop"])
    #expect(model.draft?.longestRun == "60")
    #expect(model.hasChanges)
  }
}

@Suite struct SettingsKeyTests {
  @Test func `Command-Q in the settings window is the app's own Quit, which asks about changes that are not saved`() {
    #expect(SettingsKey("q") == .quit)
    // With Shift it is the system's, to log out.
    #expect(SettingsKey("q", shift: true) == nil)
  }

  @Test func `the keys an Edit menu would give the text fields`() {
    #expect(SettingsKey("x") == .cut)
    #expect(SettingsKey("c") == .copy)
    #expect(SettingsKey("v") == .paste)
    #expect(SettingsKey("a") == .selectAll)
    #expect(SettingsKey("z") == .undo)
    #expect(SettingsKey("z", shift: true) == .redo)
    #expect(SettingsKey("v", shift: true) == nil)
    #expect(SettingsKey("w") == nil)
  }
}
