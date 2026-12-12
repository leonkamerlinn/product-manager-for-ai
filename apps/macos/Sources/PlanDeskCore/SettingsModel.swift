import Foundation
import Observation

/// The settings window's form: what the runner's `config` command printed, and a draft of it. The
/// draft is saved with one `set`; a repository is added and removed at once. Every change goes
/// through the runner's own commands, so its rules are the only ones.
///
/// How a command is run, how many agents run now and how a person is asked are given to it: the
/// app gives its one turn for commands and its alerts, a test its own.
@MainActor @Observable
public final class SettingsModel {
  /// What the config said when it was last read.
  public private(set) var loaded: SettingsDraft?
  /// What the form shows. nil: nothing was read yet, and `problem` says why once a reading is over.
  public var draft: SettingsDraft? {
    // A sentence about what was refused is over once the form says something else.
    didSet { if draft != oldValue { problem = nil } }
  }
  /// Every permission mode the runner knows.
  public private(set) var modes: [String] = []
  /// By account, a tool server's name typed to be added, not added yet.
  public var typedServers: [String: String] = [:]
  /// The runner's sentence: why the settings were not read, or why a change was not made.
  public private(set) var problem: String?

  /// What a person is asked before it is done.
  public enum Question: Equatable, Sendable {
    /// The runner starts nothing more for the repository; its folder stays.
    case remove(project: String)
    /// Another Plan desk while the runner runs `agents` agents: it stops them.
    case move(to: String, agents: Int)
  }

  private let run: @MainActor (RunnerCommand) async throws -> [String]
  private let agents: @MainActor () -> Int
  private let ask: @MainActor (Question) -> Bool
  /// How many readings were begun: one that a later reading overtook is dropped.
  @ObservationIgnored private var readings = 0

  /// `run` runs one command of the runner and gives the lines it printed, `agents` says how many
  /// agents the runner runs now, and `ask` puts a question to the person: true for yes.
  public init(
    run: @escaping @MainActor (RunnerCommand) async throws -> [String],
    agents: @escaping @MainActor () -> Int,
    ask: @escaping @MainActor (Question) -> Bool
  ) {
    self.run = run
    self.agents = agents
    self.ask = ask
  }

  /// The draft says something else than the config.
  public var hasChanges: Bool { patch != nil }

  /// What `set` would be given now.
  private var patch: String? {
    if let draft, let loaded { draft.patch(from: loaded) } else { nil }
  }

  /// Reads the settings and makes them the draft.
  public func load() async {
    await load(keepingChangesSince: nil)
  }

  /// For when the window is shown again: what the config says now, unless changes wait here.
  public func refresh() async {
    if !hasChanges { await load() }
  }

  public func revert() async {
    await load()
  }

  /// Puts the draft back to what was read, without reading again.
  public func discard() {
    draft = loaded
    problem = nil
  }

  /// Saves what was changed, with one `set`. False when it was not saved: the draft is kept, and
  /// `problem` says why unless it was the person who said no.
  public func save() async -> Bool {
    guard let sent = draft, let loaded, let patch = sent.patch(from: loaded) else { return true }
    if sent.movesPlanDesk(from: loaded), !mayMove(to: sent.server) { return false }
    do {
      _ = try await run(.set(patch: patch))
    } catch {
      problem = error.localizedDescription
      return false
    }
    // Saved: from here on a change is counted from what was sent, whatever the reading comes to.
    self.loaded = sent
    await load(keepingChangesSince: sent)
    return true
  }

  /// The menu's "Add repository", from the window: the folder was chosen already.
  public func add(path: String) async {
    await change(.add(path: path))
  }

  public func remove(_ name: String) async {
    guard ask(.remove(project: name)) else { return }
    await change(.remove(project: name))
  }

  /// Runs a command that changes the list of repositories at once, then reads the list again.
  private func change(_ command: RunnerCommand) async {
    let before = loaded
    do {
      _ = try await run(command)
    } catch {
      problem = error.localizedDescription
      return
    }
    await load(keepingChangesSince: before)
  }

  /// Reads the settings. What was changed in the form since `base` is put onto what was read; with
  /// no `base`, the form shows what was read. A reading that fails leaves the form as it is, under
  /// the sentence that says why: what was typed is not lost to a file that is broken for a moment.
  private func load(keepingChangesSince base: SettingsDraft?) async {
    // A reading takes no turn among the commands, so two can be under way. The one begun later
    // read the file later: what an earlier one brings after it is old.
    readings += 1
    let reading = readings
    do {
      let report = try SettingsReport(lines: try await run(.config))
      guard reading == readings else { return }
      let fresh = SettingsDraft(report)
      // `draft` is read here, after the command: what was typed while it ran is in it.
      draft = if let base, let draft { draft.carried(from: base, onto: fresh) } else { fresh }
      loaded = fresh
      modes = report.permissionModes
      problem = nil
    } catch {
      guard reading == readings else { return }
      problem = error.localizedDescription
    }
  }

  /// Another Plan desk while agents run: the runner stops them, so the person is asked first.
  private func mayMove(to address: String) -> Bool {
    let running = agents()
    guard running > 0 else { return true }
    return ask(.move(to: address.trimmingCharacters(in: .whitespacesAndNewlines), agents: running))
  }
}

/// What a key held with ⌘ means in the settings window. A menu bar app shows no menu bar, so the
/// window answers these keys itself: the ones an Edit menu would give its text fields.
public enum SettingsKey: Equatable, Sendable {
  case cut, copy, paste, selectAll, undo, redo
  /// The app's own Quit, which asks about changes that are not saved. Left to a menu that is there
  /// without being shown, ⌘Q would end the app without the question.
  case quit

  /// `key` is the key without what is held with it, in lower case; `shift` says ⇧ is held too.
  public init?(_ key: String, shift: Bool = false) {
    switch (key, shift) {
    case ("x", false): self = .cut
    case ("c", false): self = .copy
    case ("v", false): self = .paste
    case ("a", false): self = .selectAll
    case ("z", false): self = .undo
    case ("z", true): self = .redo
    case ("q", false): self = .quit
    default: return nil
    }
  }
}
