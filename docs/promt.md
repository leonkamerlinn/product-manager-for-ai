# Plan Desk — Full Multi-Phase Product & Workflow Prompt (Phases 1–3)

## Goal
Evolve my existing **Plan desk** repository into a personal, high-leverage software engineering automation system across a **24/7 Mac mini runner**, a **native macOS Desktop Hub**, optional **cloud workers**, and a **native iOS Companion App**.

This is not a commercial SaaS product — it is my custom engineering workflow so I can execute large-scale refactorings and feature builds with maximum parallel speed across multiple AI accounts and models, without babysitting terminals and without losing code quality.

You decide the best technical architecture, data storage, APIs, and implementation details. Extend the existing Plan desk codebase cleanly following its established conventions rather than rewriting it from scratch or breaking existing deployments and data.

---

## Core Non-Negotiable Rules
1. **No code before approval:** Agents never start building until I explicitly accept the plan. The one exception, from Phase 2: a chat I start and follow myself in the desktop editor edits right away, in its own copy of the code, and I keep or discard the result.
2. **Full transparency:** I can always see the exact instructions that will be sent to agents.
3. **Humans merge to production:** Agents never merge pull requests into the main branch — they open verified PRs and I merge manually (any future auto-merge must be an explicit per-project opt-in, never on by default).
   - **Executor agents never merge anything** and cannot push to the main branch. This is enforced by the runner on my Mac, not left to the agent's instructions or to GitHub settings: agents push with my own GitHub login, so GitHub branch protection would not stop them (it stays an optional extra).
   - **From Phase 2, only the Senior Orchestrator merges**, and only executors' work into the plan's integration branch. Merging into main stays mine, or a per-project opt-in as above.
4. **Prove risky parts first:** Before building around external CLIs, OS permissions, or cloud execution, run quick real-world tests on a scratch repo to verify how they actually behave.
5. **Strict phase boundaries:** Build, test, and let me dogfood each phase in order. Do not pull Phase 2 or Phase 3 features into an earlier phase.

---

## Phase 1 — Always-On Mac Mini Runner & Menu Bar App
**Objective:** Turn my Mac mini into a reliable 24/7 worker that picks up approved tasks automatically, handles account limits without stalling, and opens clean pull requests ready for my review.

- **24/7 Background Operation:** Runs continuously on my Mac mini, stays awake while working, survives network drops with automatic catch-up, and restarts cleanly after a reboot without needing an open terminal window.
- **Automated Task Execution & Concurrency:** Watches my Plan desk projects and runs tasks automatically up to a configurable concurrency limit (default 2), keeping every task completely isolated so concurrent tasks never interfere with each other.
- **Built-In Quality Gate:** Before an agent can hand off a task for review, enforce that its branch is up to date with main, all project tests and checks pass, any prerequisite tasks it depends on are already merged, and the agent is strictly blocked from merging PRs itself.
  - **Tests and checks** are each repository's own command, run in the task's fresh folder, so the command installs its dependencies first (for example `npm ci && npm test`). A repository whose clean install fails gets no command until that is fixed, instead of a gate that refuses every hand-in.
  - **Prerequisites** are the tasks I set the task to wait for.
  - **No merging, no pushing to main:** the runner blocks executor agents on the Mac (see rule 3).
- **Multi-Account Failover & Token Efficiency:** Seamlessly hand off work between my multiple Claude accounts (`claude` and `claude2`) when one hits its usage limit (preserving session context when possible). Handle signed-out accounts or unreachable remotes gracefully with a clear warning instead of burning retries. Keep agent runs lean with a per-account list of allowed tool servers (for example Plan desk plus Playwright) instead of an all-or-nothing switch, so agents don't load hundreds of unrelated tools but keep the ones they use to verify their work.
- **Lightweight macOS Menu Bar App:** Lives quietly in the macOS menu bar (no Dock icon, no duplicate task list or chat — all planning and review stays in the Plan desk web app; the Agents window below only shows what the agents do). *From Phase 2 the desktop editor replaces this app, and has chats, tasks, plans and review in it too.*
  - Shows: live connection status, active tasks, queued tasks, health of each AI account, and the last error if something failed.
  - Controls: open Plan desk, pause/resume work, sign in (with a notification if sign-in expires), add local project repositories, set max concurrent tasks, toggle start-at-login, and quit.
  - A settings window for the runner's settings: Plan desk's address, default account, tasks at once, longest run; per account its permission mode and allowed tool servers; per repository its test command and how work is handed in.
- **Web App Integration:** Show runner presence and simple per-task controls for choosing which account, model, and effort level runs the task.
- **Live Agent & Git View (macOS app):** In the menu bar app on my Mac, an **Agents** window lets me watch the runner's agents work, the way an AI code editor such as Cursor shows it (a reference, not something to copy):
  - **Runs:** the running ones first, then recent ones; opened from the menu, or by clicking a running task there.
  - **Activity:** what the agent thinks (as summaries), says, reads, edits (with the diff) and runs (with its whole output), plus its Plan desk calls, live.
  - **Git:** the task's branch against main (ahead/behind), its worktree, its commits, and the changed files with their diffs, including changes not committed yet.
  - **Buttons:** open the task's worktree in Finder, in my editor (VS Code or Cursor) or in Terminal, and open the task in Plan desk.
  - **It all stays on my Mac:** nothing of it goes to the server, and the app still never talks to Plan desk. Only what secret files hold (.env, keys, credentials) is hidden; everything else shows in full. Watch only: steering stays with "Message Claude".

---

## Phase 2 — Senior Orchestrator, Multi-Agent Parallelism, Quality Safeguards & Cloud Offload
**Objective:** Multiply throughput on large refactorings by introducing a Senior Orchestrator, multiple AI tools/models, safe parallel execution, and cloud workers — with strict guardrails so parallelism never degrades code quality.

### Roles & Multi-Model Routing
- **Separate Brain vs. Hands:** Let me configure a default **Senior Orchestrator** (top-tier reasoning model for architecture, planning, task splitting, and code review) separately from **Worker** agents, with per-task overrides in the web UI.
- **Multiple Coding Agents:** Expand beyond Claude accounts to support additional tools/models (such as Antigravity and Codex) so repetitive, well-bounded tasks don't burn through my primary Claude limits.

### Execution Modes
1. **Single Agent + Pre-Review:** One worker completes the task; the Senior Orchestrator audits the actual code diff and rejects internally if needed before notifying me.
2. **Multi-Subtask with Integration Branch:** For large tasks that split cleanly, the Orchestrator creates one shared integration branch. Parallel workers branch off it (never off main). As workers finish, the Orchestrator audits and merges each piece into the integration branch one by one, resolves minor conflicts, re-runs tests after each merge, and finally opens **one clean pull request into main** for my review.
3. **Parallel Bake-Off:** Run the same approved plan across 2–3 different agents side by side, let me compare the results and previews, merge only the winner, and keep losing work safe until I confirm cleanup.
4. **Engineering Roundtable:** Let multiple agents debate architecture on complex problems while the Senior Orchestrator synthesizes one unified plan for my approval.

### Merge Roles
- Only the Senior Orchestrator merges, and only executors' work into the plan's integration branch, after its diff audit. Executor agents never merge. Enforce it on the Mac, not only in instructions (both kinds of agent use my one GitHub login): for example, executors get no GitHub write access, and the runner or Orchestrator does all pushing and merging. Merging into main stays mine, or a per-project opt-in.

### Shared Project Context
- Maintain a clear, version-controlled context pack per multi-step plan (overall objective and constraints, shared interfaces and file ownership boundaries, and a running log of mid-flight decisions) so both local and cloud workers stay aligned without raw chat bloat.

### Mandatory Quality Safeguards (Anti-Degradation Rules)
The Orchestrator and agent instructions must enforce all eight safeguards:
1. **Cohesion First (Default Single Session):** Never split a task just for the sake of parallelism. Keep tightly coupled work (shared state, core rules, data schemas) in one continuous session. Split only genuinely independent modules.
2. **Spine Serial, Leaves Parallel:** Always build foundational pieces first in one session with the strongest model — core data structures, shared types/contracts, core domain logic, security boundaries, and **one complete working reference example ("golden pattern")**. Only fan out parallel workers after the spine is locked in, using that golden example as their template.
3. **Zero-Overlap File Ownership:** Explicitly assign which files/modules each subtask owns. Two parallel workers must never edit the same file; any overlap must run sequentially.
4. **Code-Grounded Handoffs:** Never hand off vague prose summaries. Point every worker to exact existing files, helpers to reuse, error-handling conventions, and the golden reference file so new code matches the existing architecture.
5. **Risk-Based Model Routing:** Keep core business logic, security/billing/anti-fraud rules, state machines, and tricky debugging on top-tier models. Assign faster/secondary models only to bounded, mechanical, pattern-following work (isolated routes, unit tests, repetitive UI modules).
6. **Owner Approves the Split First:** Before dispatching any subtasks, present the proposed split inside the plan (subtasks, file ownership, dependencies, assigned models, why it's split) headed by a **3-line Risk Header** (*Files Touched / Risk / Decisions*). Nothing starts until I approve, so I can merge subtasks back together or upgrade a model in seconds.
7. **Mandatory Orchestrator Diff Audit:** Before merging any worker's branch or surfacing a PR to me, the Senior Orchestrator must inspect the actual code changes (never trust a worker's summary alone) and send it back if it finds plan deviations, duplicated helpers, invented conventions, out-of-scope edits, weakened tests, or sloppy types.
8. **Consolidation Escape Hatch:** If a worker fails twice on the same subtask or hits a cross-boundary issue that breaks the contracts, stop parallelizing that area, log why, and consolidate the remaining coupled work into a single senior session.

### Smart Local vs. Cloud Offload
- Automatically detect when a task requires my local Mac (local tools, local databases, local secrets) versus when it can run remotely, with a manual override in the UI and a simple toggle in the macOS app to offload non-local tasks to cloud workers so my Mac mini never becomes a bottleneck during heavy parallel runs.

---

## Phase 3 — Voice, Universal "Record & Draw" Screen Annotation & iOS Companion
**Objective:** Make creating rich, unambiguous tasks effortless by talking and drawing directly over anything on my Mac screen, plus give me full mobile control on iOS.

### macOS Dual-Track Voice Capture
- Capture system audio and my microphone on separate tracks, automatically transcribe (supporting both English and Croatian), and send straight into Plan desk as a draft task.

### macOS Universal Live "Record & Draw" Overlay
- Let me explain changes like a teacher at a chalkboard while talking: a full-screen transparent drawing overlay that works universally over **anything on my Mac** — desktop, native macOS apps, design tools, terminals, or any website in any browser (never restricted to my own app).
- Keep the toolbar minimal and fast (freehand pen/circle, arrow, rectangle, text, color, undo/eraser) with an instant shortcut to switch between normal clicking/scrolling and drawing.
- **Annotated Snapshots Instead of Heavy Video:** Let me trigger a crisp snapshot on demand (with a quick *Snap & Next* shortcut) that captures the screen with my drawings baked in, automatically pairs that image with the exact spoken segment I just said (plus the active webpage URL if I happen to be in a browser), and clears the canvas as I move on.
- **Keep It Universal & Frictionless:** Do not add artificial image categories (like "reference" vs. "target"); my spoken words and visual markups naturally tell the agent whether I'm fixing my own screen or pointing to inspiration from another site or app.
- Upload the final result as one clean, step-by-step draft task with attached annotated images so both the web UI and coding agents can inspect the exact visuals alongside my instructions.

### Native iOS Companion App
- Wrap the hosted Plan desk web UI for 100% feature parity (plans, reviews, diffs, approvals) without maintaining a duplicate interface.
- Add native iOS features only where iOS requires them:
  - Background audio capture and transcription sent straight to Plan desk drafts.
  - Quick marked-up screenshots paired with voice notes (since iOS doesn't allow live drawing over other apps).
  - Live Activities / Dynamic Island showing active runs and tasks waiting on me.
  - Actionable push notifications and Action Button / Siri Shortcuts for instant capture and quick approvals.

---

## How to Work
- Before coding each phase, propose the design and step-by-step plan and flag any open decisions.
- Work on feature branches with logical commits, automated tests, and an independent review before merging.
- After completing a phase, clearly summarize what was built, what was verified automatically, and what I need to test manually on my Mac/GitHub.