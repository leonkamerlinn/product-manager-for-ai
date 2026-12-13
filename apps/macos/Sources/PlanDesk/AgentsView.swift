import PlanDeskCore
import SwiftUI

/// The Agents window: the runs on the left, the chosen run's activity in the middle, its task's git
/// state on the right. It shows; it steers nothing (Message Claude in Plan desk does that).
struct AgentsView: View {
  let model: AgentsModel

  var body: some View {
    HSplitView {
      RunsList(model: model)
        .frame(minWidth: 220, idealWidth: 260, maxWidth: 360)
      Group {
        if let run = model.run {
          ActivityColumn(model: model, run: run)
        } else {
          Placeholder(text: model.runs.isEmpty ? "No runs yet. When the runner starts an agent, it shows here." : "Choose a run.")
        }
      }
      .frame(minWidth: 380, idealWidth: 620)
      Group {
        if let run = model.run {
          GitColumn(model: model, run: run)
        } else {
          Placeholder(text: "")
        }
      }
      .frame(minWidth: 280, idealWidth: 360)
    }
  }
}

private struct Placeholder: View {
  let text: String

  var body: some View {
    Text(text)
      .foregroundStyle(.secondary)
      .multilineTextAlignment(.center)
      .padding()
      .frame(maxWidth: .infinity, maxHeight: .infinity)
  }
}

// MARK: - Runs

private struct RunsList: View {
  let model: AgentsModel

  var body: some View {
    List(selection: Binding { model.selected } set: { model.selected = $0 }) {
      let running = model.runs.filter(\.running)
      let recent = model.runs.filter { !$0.running }
      if !running.isEmpty {
        Section("Running") {
          ForEach(running) { RunRow(run: $0).tag($0.id) }
        }
      }
      Section("Recent") {
        ForEach(recent) { RunRow(run: $0).tag($0.id) }
      }
    }
    .listStyle(.sidebar)
  }
}

private struct RunRow: View {
  let run: AgentRun

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      HStack(spacing: 6) {
        if run.running {
          Circle().fill(.green).frame(width: 7, height: 7)
        }
        Text("#\(run.taskID) \(run.title)").fontWeight(.medium).lineLimit(1)
      }
      Text(run.project).font(.caption).foregroundStyle(.secondary).lineLimit(1)
      Text(summary).font(.caption).foregroundStyle(.secondary).lineLimit(1)
    }
    .padding(.vertical, 2)
  }

  private var summary: String {
    let what = run.running ? stepLabel(run.step) : "\(stepLabel(run.step)): \(Outcome.words(run.outcome))"
    return "\(what) · \(run.profile) · \(run.startedAt.formatted(.relative(presentation: .named)))"
  }
}

enum Outcome {
  static func words(_ outcome: String?) -> String {
    switch outcome {
    case "ok": "done"
    case "failed": "failed"
    case "stopped": "stopped"
    case "limit": "usage limit"
    default: "ended"
    }
  }
}

// MARK: - Activity

private struct ActivityColumn: View {
  let model: AgentsModel
  let run: AgentRun

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      header
      Divider()
      ActivityList(model: model, running: run.running)
    }
  }

  private var header: some View {
    HStack(alignment: .firstTextBaseline) {
      VStack(alignment: .leading, spacing: 3) {
        Text("#\(run.taskID) \(run.title)").font(.headline).lineLimit(2).textSelection(.enabled)
        Text(details).font(.callout).foregroundStyle(.secondary)
      }
      Spacer()
      Button("Open in Plan desk") { model.openPlanDesk() }
        .disabled(run.taskURL == nil)
    }
    .padding(12)
  }

  private var details: String {
    var parts = [stepLabel(run.step), run.profile]
    if let model = run.model { parts.append(model) }
    if run.running {
      parts.append("started \(run.startedAt.formatted(.relative(presentation: .named)))")
    } else {
      // How long it took, and why it failed, are in its last row.
      parts.append(Outcome.words(run.outcome))
    }
    return parts.joined(separator: " · ")
  }
}

/// The run's entries, following the newest one until you scroll up.
private struct ActivityList: View {
  let model: AgentsModel
  let running: Bool
  private static let end = "end"

  var body: some View {
    ScrollViewReader { proxy in
      GeometryReader { viewport in
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 0) {
            ForEach(AgentText.shown(model.entries), id: \.seq) { entry in
              EntryRow(entry: entry)
                .padding(.horizontal, 12)
                .padding(.vertical, 5)
              Divider().padding(.leading, 12)
            }
            if running {
              Text("● working…")
                .font(.callout)
                .foregroundStyle(.secondary)
                .padding(12)
            }
            Color.clear.frame(height: 1).id(Self.end)
          }
          .background(
            GeometryReader { content in
              Color.clear.preference(key: ContentFrame.self, value: content.frame(in: .named("activity")))
            }
          )
        }
        .coordinateSpace(name: "activity")
        .onPreferenceChange(ContentFrame.self) { [model] frame in
          Task { @MainActor in
            let scrolled = abs(frame.minY - Scrolled.top) > 0.5
            let grewByEntries = model.entries.count != Scrolled.count
            Scrolled.top = frame.minY
            Scrolled.count = model.entries.count
            model.following = AgentScroll.following(
              was: model.following, scrolled: scrolled, grewByEntries: grewByEntries, fromBottom: frame.maxY - viewport.size.height)
          }
        }
        .onChange(of: model.entries.count) {
          if model.following { proxy.scrollTo(Self.end, anchor: .bottom) }
        }
        .overlay(alignment: .bottomTrailing) {
          if !model.following && !AgentText.shown(model.entries).isEmpty {
            Button("Jump to latest") {
              model.following = true
              proxy.scrollTo(Self.end, anchor: .bottom)
            }
            .padding(12)
          }
        }
        .overlay {
          if AgentText.shown(model.entries).isEmpty {
            Placeholder(text: running ? "Waiting for the agent's first words…" : "This run left no activity.")
          }
        }
      }
    }
  }
}

/// The list as it was last measured: a moved top is a scroll; more entries is new entries; growth
/// with neither is a row you opened.
@MainActor private enum Scrolled {
  static var top: CGFloat = 0
  static var count = 0
}

private struct ContentFrame: PreferenceKey {
  static let defaultValue = CGRect.zero
  static func reduce(value: inout CGRect, nextValue: () -> CGRect) { value = nextValue() }
}

private struct EntryRow: View {
  let entry: AgentEntry

  var body: some View {
    let d = entry.data
    switch entry.kind {
    case .thinking:
      Line(icon: "💭", text: d.text ?? "", style: .thinking)
    case .text:
      Line(icon: "💬", text: d.text ?? "")
    case .tool:
      let name = d.name ?? ""
      Line(icon: name == "Bash" ? "▶" : name.hasPrefix("mcp__") ? "🔧" : name == "Read" ? "📄" : "🛠", label: toolName(name), text: d.summary ?? "", mono: name == "Bash")
    case .edit:
      DisclosureGroup {
        if let diff = d.diff, !diff.isEmpty {
          DiffView(text: diff)
        } else {
          Text("A secret file: its change is not shown.").font(.callout).foregroundStyle(.secondary)
        }
      } label: {
        HStack(spacing: 6) {
          Text("✏️")
          Text(d.name ?? "Edit").fontWeight(.semibold)
          Text(d.file ?? "").font(.system(.callout, design: .monospaced)).lineLimit(1).truncationMode(.middle)
          Counts(added: d.added, removed: d.removed)
        }
      }
    case .result:
      Line(icon: d.ok == false ? "⚠️" : "↳", text: d.text ?? (d.ok == false ? "failed" : "done"), style: d.ok == false ? .failed : .output, mono: true, cut: d.cut == true)
    case .gate:
      if d.passed == true {
        Line(icon: "✅", text: "The hand-in check passed.")
      } else {
        Line(icon: "⛔", label: "The hand-in check refused", text: d.text ?? "", style: .failed, mono: true)
      }
    case .run:
      if d.phase == "end" {
        Line(icon: d.outcome == "ok" ? "🏁" : "⛔", text: AgentText.ending(d), style: d.outcome == "ok" ? .plain : .failed)
      }
    }
  }
}

/// A line of the activity; text past its first line folds away under it.
private struct Line: View {
  enum Style { case plain, thinking, output, failed }
  let icon: String
  var label: String?
  let text: String
  var style = Style.plain
  var mono = false
  var cut = false

  var body: some View {
    let first = text.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? ""
    if AgentText.folds(text, cut: cut) {
      DisclosureGroup {
        Text(text + (cut ? "\n… (cut: the runner keeps 512,000 characters of one entry)" : ""))
          .font(mono ? .system(.callout, design: .monospaced) : .callout)
          .foregroundStyle(color)
          .textSelection(.enabled)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.leading, 22)
      } label: {
        head(first)
      }
    } else {
      head(first)
    }
  }

  private func head(_ first: String) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 6) {
      Text(icon).frame(width: 16)
      if let label { Text(label).fontWeight(.semibold) }
      Text(first)
        .font(mono ? .system(.callout, design: .monospaced) : .body)
        .italic(style == .thinking)
        .foregroundStyle(color)
        .lineLimit(3)
        .textSelection(.enabled)
    }
  }

  private var color: Color {
    switch style {
    case .plain: .primary
    case .thinking, .output: .secondary
    case .failed: .red
    }
  }
}

private struct Counts: View {
  let added: Int?
  let removed: Int?

  var body: some View {
    HStack(spacing: 4) {
      Text("+\(added ?? 0)").foregroundStyle(.green)
      Text("−\(removed ?? 0)").foregroundStyle(.red)
    }
    .font(.caption.monospacedDigit())
  }
}

/// A unified diff, a line a row, added lines green and removed ones red.
private struct DiffView: View {
  let text: String

  var body: some View {
    // Lazy: a lockfile's diff is thousands of lines, and only those in view are laid out.
    LazyVStack(alignment: .leading, spacing: 0) {
      ForEach(Array(diffRows(text).enumerated()), id: \.offset) { _, row in
        Text(row.text.isEmpty ? " " : row.text)
          .font(.system(.caption, design: .monospaced))
          .foregroundStyle(row.kind == .hunk ? Color.secondary : Color.primary)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 6)
          .background(background(row.kind))
      }
    }
    .textSelection(.enabled)
    .clipShape(RoundedRectangle(cornerRadius: 4))
    .overlay(RoundedRectangle(cornerRadius: 4).stroke(.quaternary))
    .padding(.vertical, 4)
  }

  private func background(_ kind: DiffRow.Kind) -> Color {
    switch kind {
    case .add: .green.opacity(0.15)
    case .del: .red.opacity(0.15)
    case .hunk: .secondary.opacity(0.1)
    case .ctx: .clear
    }
  }
}

// MARK: - Git

private struct GitColumn: View {
  let model: AgentsModel
  let run: AgentRun

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 10) {
        Text("Changes").font(.headline)
        if let git = model.git {
          branch(git)
          worktree(git.worktree)
          if !git.commits.isEmpty { commits(git.commits) }
          files(git)
          Text("Updated \(git.at.formatted(.relative(presentation: .named)))").font(.caption).foregroundStyle(.secondary)
        } else {
          if let path = run.worktree { worktree(path) }
          Text("No changes seen yet: they show after the agent first changes a file.")
            .font(.callout).foregroundStyle(.secondary)
        }
      }
      .padding(12)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
  }

  private func branch(_ git: GitSnapshot) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      HStack(spacing: 4) {
        Text(git.branch).font(.system(.callout, design: .monospaced)).textSelection(.enabled)
        Text("← \(git.base)").font(.system(.callout, design: .monospaced)).foregroundStyle(.secondary)
      }
      Text("\(git.ahead) ahead · \(git.behind) behind\(git.uncommitted > 0 ? " · \(git.uncommitted) not committed" : "")")
        .font(.caption).foregroundStyle(.secondary)
    }
  }

  private func worktree(_ path: String) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(path)
        .font(.system(.caption, design: .monospaced))
        .foregroundStyle(.secondary)
        .lineLimit(2)
        .truncationMode(.middle)
        .textSelection(.enabled)
      HStack {
        Button("Finder") { model.openFinder() }
        Button(model.editor?.name ?? "Editor") { model.openEditor() }
          .disabled(model.editor == nil)
          .help(model.editor == nil ? "Neither Cursor nor VS Code is installed." : "Open the task's folder in \(model.editor!.name).")
        Button("Terminal") { model.openTerminal() }
      }
      .disabled(!model.worktreeExists)
      if !model.worktreeExists {
        Text("The task's folder is gone (the task is done).").font(.caption).foregroundStyle(.secondary)
      }
    }
  }

  private func commits(_ commits: [GitSnapshot.Commit]) -> some View {
    VStack(alignment: .leading, spacing: 3) {
      ForEach(commits, id: \.sha) { commit in
        HStack(alignment: .firstTextBaseline, spacing: 6) {
          Text(commit.sha.prefix(7)).font(.system(.caption, design: .monospaced)).foregroundStyle(.secondary)
          Text(commit.subject).font(.callout).lineLimit(2).textSelection(.enabled)
        }
      }
    }
  }

  private func files(_ git: GitSnapshot) -> some View {
    // Lazy: a large refactoring changes thousands of files.
    LazyVStack(alignment: .leading, spacing: 4) {
      if git.files.isEmpty {
        Text("No changes against \(git.base).").font(.callout).foregroundStyle(.secondary)
      }
      ForEach(git.files) { file in
        DisclosureGroup {
          if let diff = file.diff {
            DiffView(text: diff)
          } else {
            Text(file.binary ? "A binary file: no diff." : file.cut ? "Too large to show here." : "A secret file: its diff is not shown.")
              .font(.callout).foregroundStyle(.secondary)
          }
        } label: {
          HStack(spacing: 6) {
            Text(file.status)
              .font(.system(.caption, design: .monospaced).weight(.bold))
              .foregroundStyle(file.status == "A" ? .green : file.status == "D" ? .red : .orange)
              .frame(width: 14)
            Text(file.path).font(.system(.callout, design: .monospaced)).lineLimit(1).truncationMode(.middle)
            if file.added != nil || file.removed != nil { Counts(added: file.added, removed: file.removed) }
            if file.uncommitted {
              Text("not committed").font(.caption2).foregroundStyle(.secondary)
                .padding(.horizontal, 5).overlay(Capsule().stroke(.quaternary))
            }
          }
        }
      }
      if git.cut { Text("Some diffs are too large to show here.").font(.caption).foregroundStyle(.secondary) }
    }
  }
}
