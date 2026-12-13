import Foundation

/// A task's git state as the runner last wrote it (`logs/task-<id>/git.json`, `runner/gitView.ts`).
public struct GitSnapshot: Decodable, Equatable, Sendable {
  public var at: Date
  public var branch: String
  public var base: String
  public var ahead: Int
  public var behind: Int
  public var worktree: String
  public var commits: [Commit]
  public var files: [File]
  /// How many files are not committed.
  public var uncommitted: Int
  /// Some diffs were left out for their size.
  public var cut: Bool

  public struct Commit: Decodable, Equatable, Sendable {
    public var sha: String
    public var subject: String
    public var at: String
  }

  public struct File: Decodable, Equatable, Sendable, Identifiable {
    public var path: String
    /// `M`, `A`, `D`, `R` or `U`.
    public var status: String
    public var uncommitted: Bool
    public var added: Int?
    public var removed: Int?
    public var binary: Bool
    /// Against the base; nil for a binary or secret file, or one too large.
    public var diff: String?
    public var cut: Bool

    public var id: String { path }
  }

  /// The file's snapshot; nil when there is none or it cannot be read.
  public static func read(_ url: URL) -> GitSnapshot? {
    guard let data = try? Data(contentsOf: url) else { return nil }
    return try? JSONDecoder.runner.decode(GitSnapshot.self, from: data)
  }

  /// Where the runner writes a task's snapshot.
  public static func url(logs: URL, task: Int) -> URL {
    logs.appending(path: "task-\(task)").appending(path: "git.json")
  }
}

/// One line of a unified diff.
public struct DiffRow: Equatable, Sendable {
  public enum Kind: Sendable { case add, del, ctx, hunk }
  public var kind: Kind
  public var text: String
}

/// A unified diff, a row a line. Git's header lines (`diff --git`, `index`, `---`, `+++`) are left
/// out: the file's row already names the file.
public func diffRows(_ text: String) -> [DiffRow] {
  guard !text.isEmpty else { return [] }
  var lines = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
  if text.hasSuffix("\n") { lines.removeLast() }
  let header = #/^(diff --git |index |new file mode|deleted file mode|similarity index|rename (from|to) |Binary files |--- (a\/|\/dev\/null)|\+\+\+ (b\/|\/dev\/null))/#
  return lines.compactMap { line in
    if line.prefixMatch(of: header) != nil { return nil }
    if line.hasPrefix("@@") { return DiffRow(kind: .hunk, text: line) }
    if line.hasPrefix("+") { return DiffRow(kind: .add, text: line) }
    if line.hasPrefix("-") { return DiffRow(kind: .del, text: line) }
    return DiffRow(kind: .ctx, text: line)
  }
}

/// The editor the worktree opens in: Cursor when it is there, else VS Code.
public enum Editor {
  public static let cursor = "com.todesktop.230313mzl4w4u92"
  public static let vsCode = "com.microsoft.VSCode"

  /// `installed` gives an app's location by its bundle id (`NSWorkspace.urlForApplication(withBundleIdentifier:)`).
  public static func choose(installed: (String) -> URL?) -> (name: String, app: URL)? {
    if let app = installed(cursor) { return ("Cursor", app) }
    if let app = installed(vsCode) { return ("VS Code", app) }
    return nil
  }
}
