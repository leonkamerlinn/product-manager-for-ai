import Foundation
import Testing

@testable import PlanDeskCore

/// The New project window's model, with the runner's commands answered here.
@MainActor final class NewProjectModelTests {
  var commands: [RunnerCommand] = []
  /// What a command's description file held when it ran.
  var described: [String?] = []
  var answer: [String] = []
  var failure: CommandFailed?

  func model(location: URL = URL(filePath: "/Users/me/Leon")) -> NewProjectModel {
    NewProjectModel(location: location) { command in
      self.commands.append(command)
      switch command {
      case .names(let file), .newProject(_, let file?):
        self.described.append(try? String(contentsOfFile: file, encoding: .utf8))
      default:
        self.described.append(nil)
      }
      if let failure = self.failure { throw failure }
      return self.answer
    }
  }

  @Test func `new projects go where most served repositories are, else in the home folder`() {
    let home = URL(filePath: "/Users/me")
    #expect(NewProjectModel.defaultLocation(served: ["/Users/me/Leon/a", "/Users/me/Leon/b", "/Users/me/code/c"], home: home) == URL(filePath: "/Users/me/Leon"))
    #expect(NewProjectModel.defaultLocation(served: [], home: home) == home)
  }

  @Test func `a name that cannot be a folder says why; an empty one waits`() {
    let m = model()
    #expect(m.nameProblem == nil && !m.canCreate)
    m.name = "has space"
    #expect(m.nameProblem?.contains("letters, digits") == true && !m.canCreate)
    m.name = ".hidden"
    #expect(m.nameProblem != nil)
    m.name = "macro-compass"
    #expect(m.nameProblem == nil && m.canCreate)
    #expect(m.folder == URL(filePath: "/Users/me/Leon/macro-compass"))
  }

  @Test func `names come from the description, and the first fills an empty name`() async {
    let m = model()
    #expect(!m.canSuggest, "nothing described yet")
    m.description = "A dashboard of the economy."
    answer = ["(node:1) Warning: x", #"{"names":["econ-pulse","macro-lens"]}"#]
    await m.suggest()
    #expect(commands.count == 1)
    #expect(described == ["A dashboard of the economy."])
    #expect(m.suggestions == ["econ-pulse", "macro-lens"])
    #expect(m.name == "econ-pulse")

    m.name = "my-own"
    answer = [#"{"names":["third"]}"#]
    await m.suggest()
    #expect(m.suggestions == ["third"])
    #expect(m.name == "my-own", "what you typed stays")
  }

  @Test func `a failed suggestion says why and keeps what was there`() async {
    let m = model()
    m.description = "x"
    answer = [#"{"names":["one"]}"#]
    await m.suggest()
    failure = CommandFailed(message: "Claude suggested no names: Failed to authenticate.")
    await m.suggest()
    #expect(m.problem == "Claude suggested no names: Failed to authenticate.")
    #expect(m.suggestions == ["one"])
    #expect(!m.suggesting)
  }

  @Test func `create runs new with the folder and the description, then starts over`() async throws {
    let m = model()
    m.description = "A dashboard of the economy."
    m.name = "macro-compass"
    answer = ["Created /Users/me/Leon/macro-compass: a git repository on main with README.md and PROMPT.md in its first commit.", #"Added "macro-compass" (/Users/me/Leon/macro-compass)."#]
    #expect(await m.create())
    guard case .newProject(let path, let file) = try #require(commands.last) else {
      Issue.record("not new")
      return
    }
    #expect(path == "/Users/me/Leon/macro-compass")
    #expect(file != nil)
    #expect(described.last == "A dashboard of the economy.")
    #expect(m.created?.hasPrefix("Created /Users/me/Leon/macro-compass") == true)
    #expect(m.lastCreated == "/Users/me/Leon/macro-compass", "Show in Finder opens it")
    #expect(m.name.isEmpty && m.description.isEmpty && m.suggestions.isEmpty)
  }

  @Test func `create without a description gives none; a refusal says why and keeps the form`() async throws {
    let m = model()
    m.name = "notes"
    answer = ["Created /Users/me/Leon/notes."]
    #expect(await m.create())
    guard case .newProject(_, let file) = try #require(commands.last) else { return }
    #expect(file == nil)

    m.name = "full"
    m.description = "kept"
    failure = CommandFailed(message: "/Users/me/Leon/full is not empty.")
    #expect(await !m.create())
    #expect(m.problem == "/Users/me/Leon/full is not empty.")
    #expect(m.name == "full" && m.description == "kept")
    #expect(m.created == nil)
  }

  @Test func `an answer that comes after the project was made, or after the description changed, is dropped`() async {
    var pending: CheckedContinuation<Void, Never>?
    let m = NewProjectModel(location: URL(filePath: "/Users/me/Leon")) { command in
      if case .names = command {
        await withCheckedContinuation { pending = $0 }
        return [#"{"names":["old-idea"]}"#]
      }
      return ["Created /Users/me/Leon/typed."]
    }
    m.description = "first idea"
    let asked = Task { await m.suggest() }
    while pending == nil { await Task.yield() }
    m.name = "typed"
    #expect(await m.create())
    pending?.resume()
    await asked.value
    #expect(m.name.isEmpty && m.suggestions.isEmpty, "the form stays empty for the next project")

    pending = nil
    m.description = "second idea"
    let again = Task { await m.suggest() }
    while pending == nil { await Task.yield() }
    m.description = "a different idea"
    pending?.resume()
    await again.value
    #expect(m.suggestions.isEmpty && m.name.isEmpty, "names of another description are not shown")
  }

  @Test func `choosing another folder clears the sentence about the last one`() async {
    let m = model()
    m.name = "x"
    failure = CommandFailed(message: "The folder /Users/me/Leon is not there.")
    await m.create()
    #expect(m.problem != nil)
    m.location = URL(filePath: "/Users/me/code")
    #expect(m.problem == nil)
  }
}
