import Foundation
import Testing

@testable import PlanDeskCore

@Suite struct RunnerProgramTests {
  let folder = try! Folder()

  /// A stand-in for node: it prints how it was started, then does what `body` says.
  func program(_ body: String = "") throws -> RunnerProgram {
    let node = try folder.program(
      "node",
      """
      for a in "$@"; do echo "arg: $a"; done
      echo "PATH: $PATH"
      echo "PLANDESK_HOME: $PLANDESK_HOME"
      \(body)
      """)
    return RunnerProgram(node: node, script: URL(filePath: "/checkout/runner/index.ts"), path: "/opt/tools/bin:/usr/bin:/bin", home: folder.file("home"))
  }

  @Test func `the app knows the runner from what the bundle was built with`() throws {
    let home = URL(filePath: "/Users/me/.plandesk")
    let built = [
      "PlanDeskNode": "/opt/homebrew/bin/node",
      "PlanDeskRunnerScript": "/Users/me/plan-desk/runner/index.ts",
      "PlanDeskPath": "/opt/homebrew/bin:/usr/bin:/bin",
    ]
    #expect(
      RunnerProgram(info: built, home: home)
        == RunnerProgram(
          node: URL(filePath: "/opt/homebrew/bin/node"), script: URL(filePath: "/Users/me/plan-desk/runner/index.ts"),
          path: "/opt/homebrew/bin:/usr/bin:/bin", home: home))

    // Run without a bundle (swift run), or one made by hand: the app does not guess.
    #expect(RunnerProgram(info: [:], home: home) == nil)
    #expect(RunnerProgram(info: ["PlanDeskNode": "/opt/homebrew/bin/node"], home: home) == nil)
    #expect(RunnerProgram(info: ["PlanDeskNode": "node", "PlanDeskRunnerScript": "/x/runner/index.ts"], home: home) == nil)
    #expect(RunnerProgram(info: ["PlanDeskNode": "/bin/node", "PlanDeskRunnerScript": "runner/index.ts"], home: home) == nil)
    #expect(RunnerProgram(info: ["PlanDeskNode": "/bin/node", "PlanDeskRunnerScript": "/x/runner/index.ts"], home: home)?.path == nil)
  }

  @Test func `the runner's folder is PLANDESK_HOME, then the one the bundle was built with, then ~/.plandesk`() {
    let user = URL(filePath: "/Users/me")
    #expect(RunnerProgram.home(environment: [:], info: [:], user: user) == URL(filePath: "/Users/me/.plandesk"))
    #expect(RunnerProgram.home(environment: ["PLANDESK_HOME": "  "], info: [:], user: user) == URL(filePath: "/Users/me/.plandesk"))
    #expect(RunnerProgram.home(environment: [:], info: ["PlanDeskHome": "/Volumes/work/pd"], user: user) == URL(filePath: "/Volumes/work/pd"))
    #expect(
      RunnerProgram.home(environment: ["PLANDESK_HOME": "/tmp/pd "], info: ["PlanDeskHome": "/Volumes/work/pd"], user: user)
        == URL(filePath: "/tmp/pd"))
  }

  @Test func `each command is the runner's own, started as npm starts it`() throws {
    let runner = try program()
    let start = ["--disable-warning=ExperimentalWarning", "/checkout/runner/index.ts"]
    #expect(runner.arguments(for: .login) == start + ["login"])
    #expect(runner.arguments(for: .add(path: "/Users/me/my repo")) == start + ["add", "/Users/me/my repo"])
    #expect(runner.arguments(for: .install) == start + ["install"])
    #expect(runner.arguments(for: .uninstall) == start + ["uninstall"])
    #expect(runner.arguments(for: .config) == start + ["config"])
    #expect(runner.arguments(for: .set(patch: #"{"paused":true}"#)) == start + ["set", "--json", #"{"paused":true}"#])
    #expect(runner.arguments(for: .remove(project: "my shop")) == start + ["remove", "my shop"])
    #expect(runner.arguments(for: .names(descriptionFile: "/tmp/d.txt")) == start + ["names", "--description", "/tmp/d.txt"])
    #expect(runner.arguments(for: .newProject(path: "/Users/me/Leon/macro", descriptionFile: "/tmp/d.txt")) == start + ["new", "/Users/me/Leon/macro", "--description", "/tmp/d.txt"])
    #expect(runner.arguments(for: .newProject(path: "/Users/me/Leon/macro", descriptionFile: nil)) == start + ["new", "/Users/me/Leon/macro"])
    #expect(RunnerCommand.names(descriptionFile: "x").changesNothing)
    #expect(!RunnerCommand.newProject(path: "x", descriptionFile: nil).changesNothing)
    #expect(RunnerCommand.newProject(path: "x", descriptionFile: nil).summary(of: ["Created /x: a git repository.", "Added \"x\" (/x)."]) == "Created /x: a git repository.")
  }

  @Test func `a command runs with the PATH and the folder the runner has, and gives what it printed`() async throws {
    let runner = try program(#"echo 'Added "my repo" (/Users/me/my repo).'; echo 'Its work stays on a branch here: nothing is pushed.'"#)
    let lines = try await runner.run(.add(path: "/Users/me/my repo"))
    #expect(
      lines == [
        "arg: --disable-warning=ExperimentalWarning",
        "arg: /checkout/runner/index.ts",
        "arg: add",
        "arg: /Users/me/my repo",
        "PATH: /opt/tools/bin:/usr/bin:/bin",
        "PLANDESK_HOME: \(folder.file("home").path)",
        #"Added "my repo" (/Users/me/my repo)."#,
        "Its work stays on a branch here: nothing is pushed.",
      ])
  }

  @Test func `a command that fails gives the last thing it said`() async throws {
    let runner = try program("echo 'a first line'; echo '/tmp/x is not inside a git repository.' >&2; echo; exit 1")
    await #expect(throws: CommandFailed(message: "/tmp/x is not inside a git repository.")) {
      try await runner.run(.add(path: "/tmp/x"))
    }

    // One that says nothing still fails in words.
    let silent = RunnerProgram(node: try folder.program("quiet", "exit 3"), script: URL(filePath: "/x/index.ts"), path: nil, home: folder.url)
    await #expect(throws: CommandFailed(message: "The runner's command ended with code 3 and said nothing.")) {
      try await silent.run(.login)
    }

    // And one that cannot be started says which program was not there.
    let gone = RunnerProgram(node: folder.file("no-node"), script: URL(filePath: "/x/index.ts"), path: nil, home: folder.url)
    let error = await #expect(throws: CommandFailed.self) { try await gone.run(.login) }
    #expect(error?.message.contains(folder.file("no-node").path) == true)
    #expect(error?.message.contains("scripts/bundle.sh") == true)
  }

  @Test func `what the menu says after a command is the line that matters`() {
    let added = [#"Added "shop" (/Users/me/shop)."#, "Its work stays on a branch here: nothing is pushed.", "A runner that is running picks it up in a few seconds."]
    #expect(RunnerCommand.add(path: "/Users/me/shop").summary(of: added) == #"Added "shop" (/Users/me/shop)."#)

    let signedIn = ["Sign in to Plan desk in the browser that opens now. If none opens, go to:", "https://plan.example.com/authorize?x=1", "", "Signed in to https://plan.example.com."]
    #expect(RunnerCommand.login.summary(of: signedIn) == "Signed in to https://plan.example.com.")
    #expect(RunnerCommand.install.summary(of: ["Installed /Users/me/Library/LaunchAgents/com.plandesk.runner.plist.", "The runner runs now…"]) == "The runner starts at login, and runs now.")
    #expect(RunnerCommand.uninstall.summary(of: ["Removed …"]) == "The runner no longer starts at login.")
    #expect(RunnerCommand.login.summary(of: []) == "Done.")

    #expect(RunnerCommand.set(patch: "{}").summary(of: ["Set paused: true"]) == "Saved.")
    let removed = [#"Removed "shop" from the config."#, "The runner starts nothing more for it."]
    #expect(RunnerCommand.remove(project: "shop").summary(of: removed) == #"Removed "shop" from the config."#)
    #expect(RunnerCommand.config.summary(of: ["{", "}"]) == "Done.")
  }

  @Test func `launchd is asked about this user's runner`() async throws {
    let asked = folder.file("asked")
    let launchctl = try folder.program("launchctl", #"echo "$@" >> '\#(asked.path)'; [ -f '\#(folder.file("loaded").path)' ]"#)
    let launchd = Launchd(launchctl: launchctl, user: 501, program: nil)

    #expect(await launchd.isLoaded() == false)
    try folder.write("", to: "loaded")
    #expect(await launchd.isLoaded() == true)
    #expect(try folder.text("asked") == "print gui/501/com.plandesk.runner\nprint gui/501/com.plandesk.runner\n")

    // No launchctl (not a Mac this app knows): not loaded, and no crash.
    #expect(await Launchd(launchctl: folder.file("no-launchctl"), user: 501, program: nil).isLoaded() == false)
  }

  @Test func `start at login is the runner's install and uninstall`() async throws {
    let launchd = Launchd(launchctl: folder.file("unused"), user: 501, program: try program())
    #expect(try await launchd.load().contains("arg: install"))
    #expect(try await launchd.unload().contains("arg: uninstall"))

    // Without a bundle the app cannot start the runner's commands, and says how to get one.
    let unknown = Launchd(launchctl: folder.file("unused"), user: 501, program: nil)
    let error = await #expect(throws: CommandFailed.self) { try await unknown.load() }
    #expect(error?.message.contains("scripts/bundle.sh") == true)
    await #expect(throws: CommandFailed.self) { try await unknown.unload() }
  }
}

@MainActor @Suite struct OneAtATimeTests {
  private let turn = OneAtATime()
  private let another = CommandFailed(message: "Another command of the runner is still running. Try again when it is over.")

  @Test func `a command has the turn until it is over, whether it went well or not`() async throws {
    #expect(!turn.busy)
    let printed = try await turn.run(.add(path: "/Users/me/code/shop")) { command in
      #expect(turn.busy)
      // While it runs, another command is told to wait.
      await #expect(throws: another) { try await turn.run(.login) { _ in [] } }
      return ["ran \(command.arguments.joined(separator: " "))"]
    }
    #expect(printed == ["ran add /Users/me/code/shop"])
    #expect(!turn.busy)

    await #expect(throws: CommandFailed(message: "no")) {
      try await turn.run(.set(patch: "{}")) { _ in throw CommandFailed(message: "no") }
    }
    #expect(!turn.busy)
  }

  @Test func `the settings are read while another command still runs, and that command keeps the turn`() async throws {
    // A sign-in that waits for its browser, for minutes.
    let began = AsyncStream<Void>.makeStream()
    let signedIn = AsyncStream<Void>.makeStream()
    let signIn = Task {
      try await turn.run(.login) { _ in
        began.continuation.yield()
        for await _ in signedIn.stream { break }
        return ["Signed in to https://desk.example."]
      }
    }
    for await _ in began.stream { break }
    #expect(turn.busy)

    // The settings window opens meanwhile.
    #expect(try await turn.run(.config) { _ in ["{", "}"] } == ["{", "}"])
    // The reading did not end the sign-in's turn: a change still waits for it.
    #expect(turn.busy)
    await #expect(throws: another) { try await turn.run(.set(patch: #"{"paused":true}"#)) { _ in [] } }

    signedIn.continuation.yield()
    #expect(try await signIn.value == ["Signed in to https://desk.example."])
    #expect(!turn.busy)
  }
}
