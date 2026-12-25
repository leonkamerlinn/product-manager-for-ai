import Foundation
import Observation

/// The New project window's form: a description, names Claude suggests from it, the name chosen,
/// and the folder it goes in. Creating it is the runner's `new` command, so its rules are the
/// only ones; the names come from its `names` command.
@MainActor @Observable
public final class NewProjectModel {
  /// What the project is: becomes PROMPT.md, and the README's text.
  public var description = "" {
    didSet {
      guard description != oldValue else { return }
      problem = nil
      // Names asked for before are of another description.
      asking += 1
    }
  }
  public var name = "" {
    didSet { if name != oldValue { problem = nil } }
  }
  /// Where the project's folder goes.
  public var location: URL {
    didSet { if location != oldValue { problem = nil } }
  }
  public private(set) var suggestions: [String] = []
  public private(set) var suggesting = false
  public private(set) var creating = false
  /// The runner's sentence: why names were not suggested, or why the project was not made.
  public private(set) var problem: String?
  /// What the runner said it made. While it is there the window shows the project made, not the form.
  public private(set) var created: String?
  /// The folder of the project made last.
  public private(set) var lastCreated: String?

  private let run: @MainActor (RunnerCommand) async throws -> [String]
  /// Counts what makes names asked for stale: another description, a project made.
  @ObservationIgnored private var asking = 0

  /// `run` runs one command of the runner and gives the lines it printed.
  public init(location: URL, run: @escaping @MainActor (RunnerCommand) async throws -> [String]) {
    self.location = location
    self.run = run
  }

  /// The folder that most of the served repositories are in; else the home folder.
  public static func defaultLocation(served: [String], home: URL) -> URL {
    let parents = served.map { served in
      let path = URL(filePath: served).deletingLastPathComponent().standardizedFileURL.path(percentEncoded: false)
      return path.count > 1 && path.hasSuffix("/") ? String(path.dropLast()) : path
    }
    let counts = Dictionary(parents.map { ($0, 1) }, uniquingKeysWith: +)
    guard let most = counts.max(by: { $0.value < $1.value || ($0.value == $1.value && $0.key > $1.key) })?.key else { return home }
    return URL(filePath: most)
  }

  /// Where new projects go when `folder` is chosen: a folder that is a project itself (it has a
  /// `.git`) has them beside it, not inside its repository.
  public static func place(for folder: URL) -> URL {
    FileManager.default.fileExists(atPath: folder.appending(path: ".git").path(percentEncoded: false))
      ? folder.deletingLastPathComponent() : folder
  }

  /// The name of the project made last.
  public var createdName: String? { lastCreated.map { URL(filePath: $0).lastPathComponent } }

  /// The project's folder.
  public var folder: URL { location.appending(path: name.trimmingCharacters(in: .whitespaces)) }

  /// Why the name cannot be a folder; nil when it can, or when nothing is typed yet.
  public var nameProblem: String? {
    let typed = name.trimmingCharacters(in: .whitespaces)
    guard !typed.isEmpty else { return nil }
    return typed.wholeMatch(of: #/[A-Za-z0-9][A-Za-z0-9._-]{0,99}/#) == nil
      ? "A name has letters, digits, dots, dashes or underscores (100 at most), and starts with a letter or digit." : nil
  }

  public var canSuggest: Bool { !description.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !suggesting && !creating }
  public var canCreate: Bool { !name.trimmingCharacters(in: .whitespaces).isEmpty && nameProblem == nil && !creating }

  /// Asks the runner for names from the description. The first fills the name when none is typed.
  public func suggest() async {
    guard canSuggest else { return }
    suggesting = true
    defer { suggesting = false }
    do {
      let file = try write(description)
      defer { try? FileManager.default.removeItem(at: file) }
      let asked = asking
      let lines = try await run(.names(descriptionFile: file.path))
      // Made meanwhile, or described otherwise: these names are not for what the form holds now.
      guard asked == asking else { return }
      let names = Self.names(in: lines)
      guard !names.isEmpty else { throw CommandFailed(message: "Claude suggested no names. Try again, or type one.") }
      suggestions = names
      if name.trimmingCharacters(in: .whitespaces).isEmpty { name = names[0] }
      problem = nil
    } catch {
      problem = error.localizedDescription
    }
  }

  /// Back to the form, from the project just made. What is typed in the form stays.
  public func startAnother() {
    created = nil
    lastCreated = nil
  }

  /// Makes the project. True when it was made: the form is then empty, for the next one.
  @discardableResult
  public func create() async -> Bool {
    guard canCreate else { return false }
    creating = true
    defer { creating = false }
    created = nil
    do {
      let text = description.trimmingCharacters(in: .whitespacesAndNewlines)
      let file = text.isEmpty ? nil : try write(description)
      defer { if let file { try? FileManager.default.removeItem(at: file) } }
      let path = folder.path(percentEncoded: false)
      let lines = try await run(.newProject(path: path, descriptionFile: file?.path))
      created = RunnerCommand.newProject(path: path, descriptionFile: nil).summary(of: lines)
      lastCreated = path
      description = ""
      name = ""
      suggestions = []
      problem = nil
      asking += 1
      return true
    } catch {
      problem = error.localizedDescription
      return false
    }
  }

  /// The description in a file of its own for the runner: a long text with any characters, never on a command line.
  private func write(_ text: String) throws -> URL {
    let file = FileManager.default.temporaryDirectory.appending(path: "plandesk-description-\(UUID().uuidString).txt")
    try Data(text.utf8).write(to: file)
    return file
  }

  /// The names in what `names` printed: the line that is its JSON (a warning of node's may come with it).
  static func names(in lines: [String]) -> [String] {
    struct Said: Decodable { var names: [String] }
    for line in lines.reversed() where line.hasPrefix("{") {
      if let said = try? JSONDecoder().decode(Said.self, from: Data(line.utf8)) { return said.names }
    }
    return []
  }
}
