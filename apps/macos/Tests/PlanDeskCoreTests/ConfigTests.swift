import Foundation
import Testing

@testable import PlanDeskCore

/// A config as a person keeps one: keys this app does not know, in an order and a layout of their own.
private let written = """
  {
    "server": "https://plan.example.com",
    "max_active_tasks": 3,
    "theme": { "accent": "blue", "sizes": [1, 2.5, "x"] },
    "paused": false,
    "drivers": {
      "claude": { "command": "claude", "future_flag": true },
      "claude2": { "command": "claude", "config_dir": "~/.claude-2", "paused": false }
    },
    "repos": { "alpha": { "path": "/Users/me/alpha", "note": "a \\"quoted\\" {brace}, \\"paused\\": false" } },
    "run_timeout_minutes": 120
  }

  """

@Suite struct ConfigTests {
  let home = try! Folder()
  var store: ConfigStore { ConfigStore(home: home.url) }

  @Test func `reads what the app shows`() throws {
    try home.write(written, to: "config.json")
    #expect(store.read() == RunnerConfig(server: "https://plan.example.com", maxActiveTasks: 3, paused: false))
  }

  @Test func `reads the folders of the repositories the runner serves`() throws {
    #expect(store.repositoryFolders() == [], "no file")
    try home.write(written, to: "config.json")
    #expect(store.repositoryFolders() == ["/Users/me/alpha"])
  }

  @Test func `pausing rewrites only paused and keeps unknown keys`() throws {
    try home.write(written, to: "config.json")
    let file = { try FileManager.default.attributesOfItem(atPath: home.file("config.json").path)[.systemFileNumber] as? Int }
    let first = try file()

    try store.setPaused(true)
    // The runner reads the file whenever it changes: it is put in place whole, never written into.
    #expect(try file() != first)
    #expect(try home.text("config.json") == written.replacingOccurrences(of: #""paused": false,\#n  "drivers""#, with: #""paused": true,\#n  "drivers""#))
    #expect(store.read().paused == true)
    #expect(store.read().server == "https://plan.example.com")

    try store.setPaused(false)
    #expect(try home.text("config.json") == written)

    // Nothing is left beside the file: the runner watches this folder.
    #expect(try FileManager.default.contentsOfDirectory(atPath: home.url.path) == ["config.json"])
  }

  @Test func `a key the file does not have yet is added after the others`() throws {
    try home.write("{\n  \"server\": \"http://127.0.0.1:4317\",\n  \"extra\": [1, {\"a\": null}]\n}\n", to: "config.json")
    try store.setPaused(true)
    #expect(try home.text("config.json") == "{\n  \"server\": \"http://127.0.0.1:4317\",\n  \"extra\": [1, {\"a\": null}],\n  \"paused\": true\n}\n")

    try home.write(#"{"extra":1}"#, to: "config.json")
    try store.setPaused(true)
    #expect(try home.text("config.json") == #"{"extra":1,"paused":true}"#)

    try home.write("{}\n", to: "config.json")
    try store.setMaxActiveTasks(4)
    #expect(try home.text("config.json") == "{\n  \"max_active_tasks\": 4\n}\n")
  }

  @Test func `with no config file yet, one is made that says only what was set`() throws {
    let fresh = ConfigStore(home: home.file("new-home"))
    try fresh.setPaused(true)
    #expect(try String(contentsOf: home.file("new-home/config.json"), encoding: .utf8) == "{\n  \"paused\": true\n}\n")
    #expect(fresh.read() == RunnerConfig(server: "http://127.0.0.1:4317", maxActiveTasks: 2, paused: true))
  }

  @Test func `maximum tasks is kept between 1 and 8`() throws {
    try home.write(written, to: "config.json")

    #expect(try store.setMaxActiveTasks(5) == 5)
    #expect(store.read().maxActiveTasks == 5)
    #expect(try home.text("config.json") == written.replacingOccurrences(of: #""max_active_tasks": 3"#, with: #""max_active_tasks": 5"#))

    #expect(try store.setMaxActiveTasks(0) == 1)
    #expect(store.read().maxActiveTasks == 1)
    #expect(try store.setMaxActiveTasks(-3) == 1)
    #expect(try store.setMaxActiveTasks(99) == 8)
    #expect(store.read().maxActiveTasks == 8)
    #expect(try store.setMaxActiveTasks(8) == 8)
    #expect(ConfigStore.maximumTasks == 1...8)
  }

  @Test func `a picker of tasks at once offers 1 to 8, and a higher value somebody set by hand`() {
    #expect(ConfigStore.taskChoices(with: 2) == Array(1...8))
    #expect(ConfigStore.taskChoices(with: 8) == Array(1...8))
    #expect(ConfigStore.taskChoices(with: 12) == Array(1...8) + [12])
  }

  @Test(arguments: [#"{"paused": false,"#, "[]", "not json", ""])
  func `a config file that cannot be read is left as it is`(broken: String) throws {
    try home.write(broken, to: "config.json")
    #expect(throws: ConfigError.unreadable(file: home.file("config.json").path)) { try store.setPaused(true) }
    #expect(throws: ConfigError.self) { try store.setMaxActiveTasks(4) }
    #expect(try home.text("config.json") == broken)
  }

  @Test func `a key that is in the file twice is not set: which one counts is not this app's to say`() throws {
    let twice = #"{"paused": false, "server": "http://127.0.0.1:4317", "paused": false}"#
    try home.write(twice, to: "config.json")
    #expect(throws: ConfigError.self) { try store.setPaused(true) }
    #expect(try home.text("config.json") == twice)
  }

  @Test func `the error says which file, and that it was left alone`() {
    let error = ConfigError.unreadable(file: "/Users/me/.plandesk/config.json")
    #expect(error.localizedDescription == "/Users/me/.plandesk/config.json cannot be read as a config, so it was left as it is. Put it right by hand.")
  }

  @Test(.timeLimit(.minutes(1)))
  func `the store tells each change of the config once`() async throws {
    var configs = store.configs(every: .milliseconds(20)).makeAsyncIterator()
    #expect(await configs.next() == RunnerConfig())
    try store.setPaused(true)
    #expect(await configs.next() == RunnerConfig(server: "http://127.0.0.1:4317", maxActiveTasks: 2, paused: true))
  }
}
