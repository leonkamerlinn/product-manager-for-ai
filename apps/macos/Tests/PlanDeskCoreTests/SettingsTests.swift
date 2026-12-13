import Foundation
import Testing

@testable import PlanDeskCore

extension SettingsDraft {
  fileprivate func account(_ name: String) -> Account? { accounts.first { $0.name == name } }
  fileprivate func repository(_ name: String) -> Repository? { repositories.first { $0.name == name } }

  fileprivate mutating func account(_ name: String, _ change: (inout Account) -> Void) throws {
    let index = try #require(accounts.firstIndex { $0.name == name })
    change(&accounts[index])
  }

  fileprivate mutating func repository(_ name: String, _ change: (inout Repository) -> Void) throws {
    let index = try #require(repositories.firstIndex { $0.name == name })
    change(&repositories[index])
  }
}

@Suite struct SettingsTests {
  /// What the runner's `config` command printed in its own test (tests/runner-cli.test.ts).
  let lines: [String]
  let report: SettingsReport
  let loaded: SettingsDraft

  init() throws {
    lines = String(decoding: try fixture("config"), as: UTF8.self).split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
    report = try SettingsReport(lines: lines)
    loaded = SettingsDraft(report)
  }

  @Test func `reads what the runner's config command prints`() {
    #expect(report.file == "/Users/me/.plandesk/config.json")
    #expect(report.config.server == "https://desk.example")
    #expect(report.config.maxActiveTasks == 3)
    #expect(report.config.defaultProfile == "claude2")
    #expect(report.config.runTimeoutMinutes == 90)
    #expect(report.config.drivers["claude"] == .init(permissionMode: "auto", strictMCP: false, mcpServers: ["playwright"], mcpServer: "pm"))
    #expect(report.config.drivers["claude2"] == .init(permissionMode: "plan", strictMCP: true, mcpServer: "pm"))
    // The tool servers the runner has seen, by account: what the window offers.
    #expect(report.serversSeen == ["claude2": ["playwright", "pm"]])
    #expect(report.config.repos["shop"] == .init(path: "/Users/me/code/shop", testCommand: "npm test", deliver: .branch))
    #expect(report.config.repos["notes"] == .init(path: "/Users/me/code/notes", testCommand: nil, deliver: nil))
    // What the remote decides is there for every repository, whatever its own `deliver` says.
    #expect(report.remoteDelivers == ["shop": .pr, "notes": .branch, "gone": .branch])
    #expect(report.permissionModes == ["acceptEdits", "auto", "bypassPermissions", "manual", "dontAsk", "plan"])
  }

  @Test func `a line that is not part of the settings, before or after them, is skipped`() throws {
    // The app reads both of the command's streams as one: a warning of node's comes with the settings.
    #expect(try SettingsReport(lines: ["(node:1) Warning: something"] + lines + ["", "done"]) == report)
  }

  @Test func `output without settings says so`() {
    let nothing = #expect(throws: CommandFailed.self) { try SettingsReport(lines: ["hello"]) }
    #expect(nothing?.message.contains("config") == true)

    // An object that is not the settings is not read as them.
    let other = #expect(throws: CommandFailed.self) { try SettingsReport(lines: ["{", #"  "file": 1"#, "}"]) }
    #expect(other?.message.contains("config") == true)
    #expect(throws: CommandFailed.self) { try SettingsReport(lines: []) }
  }

  @Test func `the draft is the form's values, accounts and repositories by name`() {
    #expect(loaded.server == "https://desk.example")
    #expect(loaded.defaultAccount == "claude2")
    #expect(loaded.tasksAtOnce == 3)
    // As a field shows it.
    #expect(loaded.longestRun == "90")

    #expect(loaded.accounts.map(\.name) == ["claude", "claude2"])
    #expect(loaded.account("claude2") == .init(name: "claude2", permissionMode: "plan", toolServers: .planDeskOnly, serversSeen: ["playwright", "pm"]))
    #expect(loaded.account("claude")?.toolServers == .these(["playwright"]))
    #expect(loaded.account("claude")?.serversSeen == [])

    #expect(loaded.repositories.map(\.name) == ["gone", "notes", "shop"])
    #expect(loaded.repository("shop") == .init(name: "shop", path: "/Users/me/code/shop", testCommand: "npm test", handIn: .branch, remoteDelivers: .pr))
    #expect(loaded.repository("notes")?.handIn == .remoteDecides)
    #expect(loaded.repository("notes")?.testCommand == "")
    #expect(loaded.repository("notes")?.remoteDelivers == .branch)
  }

  @Test func `saving sends only what was changed`() throws {
    #expect(loaded.patch(from: loaded) == nil)

    var one = loaded
    one.defaultAccount = "claude"
    #expect(one.patch(from: loaded) == #"{"default_profile":"claude"}"#)

    var many = loaded
    many.tasksAtOnce = 5
    many.longestRun = "60"
    try many.account("claude") { $0.permissionMode = "acceptEdits" }
    try many.account("claude2") { $0.toolServers = .all }
    try many.repository("notes") { $0.testCommand = " make check " }
    try many.repository("shop") {
      $0.testCommand = ""
      $0.handIn = .remoteDecides
    }
    #expect(
      many.patch(from: loaded)
        == #"{"drivers":{"claude":{"permission_mode":"acceptEdits"},"claude2":{"mcp_servers":null,"strict_mcp":false}},"max_active_tasks":5,"repos":{"notes":{"test_command":"make check"},"shop":{"deliver":null,"test_command":null}},"run_timeout_minutes":60}"#
    )

    var handIn = loaded
    try handIn.repository("notes") { $0.handIn = .pullRequest }
    #expect(handIn.patch(from: loaded) == #"{"repos":{"notes":{"deliver":"pr"}}}"#)
    try handIn.repository("notes") { $0.handIn = .branch }
    #expect(handIn.patch(from: loaded) == #"{"repos":{"notes":{"deliver":"branch"}}}"#)
  }

  @Test func `what only looks different is not a change`() throws {
    var same = loaded
    same.server = " https://desk.example/ "
    same.longestRun = " 090 "
    try same.repository("notes") { $0.testCommand = "   " }
    #expect(same.patch(from: loaded) == nil)
    #expect(same.movesPlanDesk(from: loaded) == false)

    var moved = loaded
    moved.server = "https://other.example"
    #expect(moved.patch(from: loaded) == #"{"server":"https://other.example"}"#)
    #expect(moved.movesPlanDesk(from: loaded) == true)
    // An address goes into the patch as the runner would keep it.
    moved.server = " https://other.example// "
    #expect(moved.patch(from: loaded) == #"{"server":"https://other.example"}"#)
  }

  @Test func `the longest run is what was typed: a whole number is sent as one, anything else as it is for the runner to refuse`() {
    var draft = loaded
    draft.longestRun = " 45 "
    #expect(draft.patch(from: loaded) == #"{"run_timeout_minutes":45}"#)
    // The field shows what the draft holds, so the runner's sentence is about what is on screen.
    for typed in ["12a", "", "1.5", "ninety"] {
      draft.longestRun = typed
      #expect(draft.longestRun == typed)
      let patch = draft.patch(from: loaded).flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: String] }
      #expect(patch == ["run_timeout_minutes": typed])
    }
    // Not a number in the range either: the runner says so.
    draft.longestRun = "0"
    #expect(draft.patch(from: loaded) == #"{"run_timeout_minutes":0}"#)
  }

  @Test func `a name with a dot or a quote is its own key in the patch`() throws {
    let name = #"my.shop "x""#
    var odd = report
    odd.config.repos = [name: .init(path: "/Users/me/code/my.shop", testCommand: nil, deliver: nil), "shop": .init(path: "/Users/me/code/shop", testCommand: nil, deliver: nil)]
    odd.remoteDelivers = [name: .branch, "shop": .branch]
    let before = SettingsDraft(odd)
    var draft = before
    try draft.repository(name) { $0.testCommand = "t" }

    let patch = try #require(draft.patch(from: before))
    let read = try #require(try JSONSerialization.jsonObject(with: Data(patch.utf8)) as? [String: [String: [String: String]]])
    #expect(read == ["repos": [name: ["test_command": "t"]]])
  }

  @Test func `tool servers: every one, Plan desk only, or a list; a choice sends the list and takes strict_mcp off`() throws {
    // No list and no strict_mcp: every server the account has.
    var plain = report
    plain.config.drivers["claude"] = .init(permissionMode: "auto", strictMCP: false)
    #expect(SettingsDraft(plain).account("claude")?.toolServers == .all)
    plain.config.drivers["claude"] = .init(permissionMode: "auto", strictMCP: false, mcpServers: [])
    #expect(SettingsDraft(plain).account("claude")?.toolServers == .planDeskOnly)

    for (choice, sent) in [
      (ToolServers.all, #""mcp_servers":null,"strict_mcp":false"#),
      // Plan desk only is the strict switch: only Plan desk's server, by its address, not a list of names.
      (.planDeskOnly, #""mcp_servers":null,"strict_mcp":true"#),
      (.these(["playwright", "cloudflare"]), #""mcp_servers":["playwright","cloudflare"],"strict_mcp":false"#),
    ] {
      var draft = loaded
      try draft.account("claude") { $0.toolServers = choice }
      #expect(draft.patch(from: loaded) == #"{"drivers":{"claude":{"# + sent + #"}}}"#)
    }
    // The tick boxes: every name seen and every name listed, but not Plan desk's own, which always loads.
    var account = try #require(loaded.account("claude2"))
    #expect(account.serverChoices == ["playwright"])
    account.toolServers = .these(["cloudflare"])
    #expect(account.serverChoices == ["cloudflare", "playwright"])

    // Unchanged: nothing is sent.
    var same = loaded
    try same.account("claude") { $0.toolServers = .these(["playwright"]) }
    #expect(same.patch(from: loaded) == nil)
  }

  @Test func `the window offers every permission mode but bypassPermissions, and shows it for an account that has it`() throws {
    let offered = ["acceptEdits", "auto", "manual", "dontAsk", "plan"]
    #expect(SettingsDraft.permissionChoices(of: report.permissionModes, current: "auto") == offered)
    #expect(SettingsDraft.permissionChoices(of: report.permissionModes, current: "bypassPermissions") == offered + ["bypassPermissions"])

    // An account that has it by hand keeps it through a save of something else: it is not sent.
    var byHand = report
    byHand.config.drivers["claude"] = .init(permissionMode: "bypassPermissions", strictMCP: false)
    let before = SettingsDraft(byHand)
    var draft = before
    draft.tasksAtOnce = 5
    #expect(draft.patch(from: before) == #"{"max_active_tasks":5}"#)
  }

  @Test func `after adding or removing a repository, what was typed is carried onto the new list`() throws {
    var draft = loaded
    draft.server = "https://other.example"
    draft.tasksAtOnce = 6
    try draft.account("claude") { $0.permissionMode = "plan" }
    try draft.repository("notes") { $0.testCommand = "make" }
    // Typed for a repository that is then removed: it goes with it.
    try draft.repository("gone") { $0.testCommand = "never" }

    var changed = report
    changed.config.repos["gone"] = nil
    changed.remoteDelivers["gone"] = nil
    changed.config.repos["new"] = .init(path: "/Users/me/code/new", testCommand: nil, deliver: nil)
    changed.remoteDelivers["new"] = .pr
    let fresh = SettingsDraft(changed)

    let carried = draft.carried(from: loaded, onto: fresh)
    #expect(carried.server == "https://other.example")
    #expect(carried.tasksAtOnce == 6)
    #expect(carried.longestRun == "90")
    #expect(carried.account("claude")?.permissionMode == "plan")
    #expect(carried.account("claude2") == fresh.account("claude2"))
    #expect(carried.repositories.map(\.name) == ["new", "notes", "shop"])
    #expect(carried.repository("notes")?.testCommand == "make")
    #expect(carried.repository("shop") == fresh.repository("shop"))
    #expect(carried.repository("new") == fresh.repository("new"))
    // Save then sends what was typed, and nothing about the repository that came or went.
    #expect(carried.patch(from: fresh) == #"{"drivers":{"claude":{"permission_mode":"plan"}},"max_active_tasks":6,"repos":{"notes":{"test_command":"make"}},"server":"https://other.example"}"#)
  }
}
