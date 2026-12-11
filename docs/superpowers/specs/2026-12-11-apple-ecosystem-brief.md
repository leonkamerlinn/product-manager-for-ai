# Apple-ecosystem brief (the owner's brief, 11 Dec 2026)

This is the brief the owner gave for growing Plan desk into a Mac and iPhone setup. It is kept here so that Phases 2 and 3 can be designed from it.

How to read it:

- **Phase 1 is specified by `2026-12-11-runner-design.md`, not by this brief.** That design changes several points of the brief (a TypeScript runner instead of a Swift daemon, pull requests the owner merges, no cloud offload yet) and says why. Where the design is silent, the brief does not apply to Phase 1.
- Phases 2 and 3 have no design yet. Each gets its own, written after the phase before it has been used on real projects.
- The wording below is the owner's. Only the layout changed: the inline bullets became lists.

## The brief

### Role and objective

Act as a Principal Full-Stack and Apple Ecosystem Architect. Evolve the existing Plan desk repository (product-manager-for-ai, Node 24 + Express 5 + built-in node:sqlite + React 19/Vite 8 + MCP server) into an Apple-ecosystem-style monorepo adding a native macOS Desktop Hub and a native iOS Companion App.

Do NOT rewrite Plan desk, replace SQLite, or add a redundant WebSocket server. Extend the existing single-process server, web UI, and plugin strictly following all codebase conventions while reusing existing primitives (OAuth 2.1 + PKCE, /api/events SSE, task_waits_for holds, task_auto_done, /api/problems/report) and preserving Plan desk's two core promises:

1. Nothing is built before the owner accepts a plan (server-enforced in server/domain/tasks.ts).
2. The owner always sees the exact text agents will receive (single renderer in server/domain/render.ts).

### 1. Monorepo layout (preserving existing deploy)

Keep the existing root structure and Docker/Caddy/GitHub Actions deploy intact while adding native Apple apps and shared Swift code:

- `server/`: Existing Node 24 + Express 5 + node:sqlite + @modelcontextprotocol/sdk server (stays single-process, zero build step, type-stripped TS).
- `web/`: Existing React 19 + Vite 8 SPA (imports types straight from server/domain/types.ts).
- `plugin/`: Existing Claude Code pm plugin (commands/work.md).
- `apps/macos/`: NEW native macOS SwiftUI Menu Bar & Desktop Hub (launchd LaunchAgent, native wake assertion, SSE/OAuth daemon, AgentDriver CLI registry, Git worktree manager, local MCP server, ScreenCaptureKit/Core Audio dual-track transcriber).
- `apps/ios/`: NEW native iOS SwiftUI Companion App (thin WKWebView shell loading hosted Plan desk web UI for zero-duplication 100% PM parity + pure native Swift ONLY for ReplayKit Broadcast Upload Extension, Live Activities / Dynamic Island, Actionable Push Notifications, and Action Button / Siri Shortcuts).
- `packages/swift-core/`: NEW shared Swift Package for macOS + iOS (OAuth 2.1 + PKCE client, /api/events SSE client with reconnect + catch-up sync, shared models, swappable transcription service).
- `packages/cloud-worker/`: (Phase 2) Optional ephemeral container (Google Cloud Run Job) for non-Claude API agents (Gemini/Codex) against GitHub repos.

### 2. Additive SQLite schema (zero migrations)

Follow the strict convention in server/db.ts: new data gets a new table (CREATE TABLE IF NOT EXISTS) so existing pm.db files work with zero migrations. Add:

- `task_execution_config`: task_id, agent_profile (claude, claude2, agy, codex, multi), mode (single, bakeoff, roundtable), model, effort_level (low, medium, high), orchestrator_profile.
- `task_locality`: task_id, requires_local_mac (0/1), reason (e.g., "Needs local gcloud CLI").
- `task_runtime`: task_id, execution_location (local_mac, cloud), cloud_session_url, runner_id, started_at.
- `task_variants`: task_id, variant_index, agent_profile, branch, worktree_path, pr_url, preview_url, winner (0/1) — for Parallel Bake-Offs.

All state changes and guards MUST live in server/domain/tasks.ts (called by both server/api.ts and server/mcp.ts). Any text agents read MUST be built in server/domain/render.ts.

### 3. Always-on macOS daemon (hardened for Mac mini)

- **OS-Level Persistence & Wake:** Run apps/macos as a launchd LaunchAgent (KeepAlive = true), hold a native macOS power assertion in Swift (IOPMAssertion, preventing system/disk sleep without blocking display sleep) instead of relying on a manual caffeinate terminal window, and document enabling sudo pmset -a autorestart 1 on the Mac mini.
- **OAuth + Resilient SSE:** Authenticate once via Plan desk's existing OAuth 2.1 + PKCE flow (90-day rotating refresh tokens in hosted mode; plain HTTP on 127.0.0.1:4317 in local mode) and maintain a persistent /api/events SSE connection with exponential-backoff reconnect. On every reconnect, run an immediate catch-up sync against GET /api/projects to pick up any tasks queued or accepted during a network blip.
- **Auto-Wake & Concurrency Throttle:** When a change event fires (queued draft, accepted plan, unread message, or check request), the daemon wakes automatically and spawns the assigned CLI — eliminating idle wait_for_activity loops and 25-minute /pm:work timeouts. Enforce a configurable max_active_tasks concurrency cap (default 2-3) so queued work drains smoothly without flooding the owner's Needs you tab.
- **Thin AgentDriver Registry & Healthchecks:** Register local CLIs (claude, claude2, agy, codex) and local Git repo paths behind a minimal Swift AgentDriver protocol (build command, env vars, version healthcheck). Never parse CLI stdout for task state — let Plan desk's existing MCP tools remain the single source of truth; the daemon only spawns processes and monitors exit codes. Run startup version/auth checks and report CLI crashes, missing binaries, or expired tokens straight to Plan desk's existing POST /api/problems/report endpoint.
- **Isolated Git Worktrees & Seamless Limit Handoff:** Every local task or parallel agent runs in its own isolated Git worktree/branch (reporting branch, worktree_path, pr_url, commit_sha to existing task_git) so symlinked claude / claude2 profiles never collide. If claude hits a usage limit mid-task, resume the exact session with full context via claude2 --resume [session-id].

### 4. Multi-agent controls, cohesion, merge safety and routing

Add compact controls on the Web Task page (web/src/, next to Priority, Tags, Hold, and Auto-done, with Explanations.tsx tooltips):

- **Agent Profile & Execution Mode:**
  1. Single Agent: One assigned CLI executes the task end-to-end.
  2. Parallel Bake-Off: Dispatch the same accepted plan to 2-3 agents simultaneously in isolated worktrees, recording each build in task_variants for side-by-side preview and winner selection.
  3. Engineering Roundtable: Multiple agents debate architecture while a user-designated Senior Orchestrator synthesizes and submits the final plan.
- **Model & Effort Level:** Per-task model selector and reasoning effort (low, medium, high).
- **Cohesion-Aware Planning & File-Lock Chaining:** Update workPrompt() in server/mcp.ts AND plugin/commands/work.md identically (keep the parity test green and bump the plugin version):
  - Bundle tightly coupled subtasks (shared files, DB schema, sequential state) into ONE composite task for a single continuous session.
  - Declare explicit file ownership per task in contracts.md. If two subtasks touch shared files (e.g., server/db.ts, package.json, shared types), automatically chain Task B onto Task A using Plan desk's existing set_hold(waits_for: [A]) tool so only zero-overlap tasks run in parallel.
  - Open every plan and review summary with a 3-line Risk Header (Files Touched / Risk / Decisions) for fast scanning without rubber-stamping; encourage Plan desk's existing Auto-done toggle for low-risk chores verified by npm test + npm run typecheck.
- **Mandatory Rebase + Test Gate:** Before calling submit_for_review, the runner executes git fetch && git rebase origin/main and npm test inside the worktree so the agent resolves any merge conflict inside its own session before reaching Needs you.
- **Smart Local vs. Cloud Routing:**
  - Orchestrator flags requires_local_mac = true when a task needs local CLIs (gcloud, Xcode, Docker), local DBs, or local secrets; owner can override in UI.
  - macOS app exposes a boolean setting: Auto-offload non-local tasks to cloud.
  - If requires_local_mac is true OR toggle is OFF: run locally in a Git worktree (status badge: Running Locally).
  - If requires_local_mac is false AND toggle is ON: push branch/plan to GitHub and offload (status badge: Running in Cloud). For claude/claude2, invoke claude --cloud with the chosen account profile and record cloud_session_url in task_runtime. For non-Claude agents (Phase 2), dispatch to packages/cloud-worker via official APIs (do not headlessly wrap agy).

### 5. Three-layer shared context system

Prevent multi-agent context loss without context rot from raw chat dumps:

1. **Git-Backed Context Pack (Local + Cloud):** Before fanning out subtasks, the Orchestrator commits .plandesk/plans/[plan-id]/ containing plan.md (master objective + constraints), contracts.md (shared TS/Swift/API interfaces, schemas, explicit file ownership boundaries), and decisions.md (append-only mid-flight decisions). Because it lives in Git, claude --cloud workers inherit it automatically.
2. **Local MCP Server (Built into apps/macos):** Exposes get_plan_context(), log_decision(summary), and get_task_diff(task_id) to all local CLIs.
3. **Smart Bootstrap Wrapper:** macOS daemon prepends a tight instruction to each spawned CLI to read plan.md and contracts.md first, execute only its assigned task, and log new decisions before exiting.

### 6. Dual-track audio transcription (macOS and iOS)

- **macOS (apps/macos):** Capture system audio + microphone on separate tracks using ScreenCaptureKit / Core Audio process taps (no virtual audio driver hacks). Transcribe via packages/swift-core (swappable Deepgram WebSocket streaming / chunked OpenAI Whisper, EN + HR auto-detection) and send directly to POST /api/tasks as a draft in the selected project.
- **iOS (apps/ios):** Embed a native ReplayKit Broadcast Upload Extension (strict 50MB RAM limit, ignore .video buffers, AVAudioConverter to 16kHz mono 16-bit PCM, separate [Video] and [Me] tracks, shared App Group JSONL/SQLite persistence) pushing transcripts straight to POST /api/tasks, plus Live Activities / Dynamic Island (driven by /api/events), Actionable Push Notifications (APNs), and Action Button / Siri Shortcuts.

### 7. Phased implementation plan and strict phase gates

Design each phase in docs/superpowers/ before coding, verify every phase with npm test and npm run typecheck (plus Swift build/tests), and dogfood each phase on real projects before starting the next:

- **Phase 1 (Lean Core Loop — Build & Dogfood First):** Add the 4 additive SQLite tables, domain rules in server/domain/tasks.ts, render updates in server/domain/render.ts, REST/MCP endpoints, Web UI controls, and apps/macos menu bar LaunchAgent (IOPMAssertion, OAuth + resilient /api/events SSE with catch-up sync, max_active_tasks cap, AgentDriver registry for claude/claude2 with /api/problems/report healthchecks, Git worktrees with rebase+test gate, and claude --cloud auto-offload toggle).
- **Phase 2 (Multi-Agent Modes & Shared Context):** Add Cohesion-Aware + file-lock chaining + 3-line Risk Header rules to server/mcp.ts and plugin/commands/work.md, .plandesk/ Context Pack generator, macOS Local MCP Server, Parallel Bake-Off UI (task_variants), Engineering Roundtable + Senior Orchestrator, and optional packages/cloud-worker.
- **Phase 3 (Audio & iOS Companion):** Add macOS ScreenCaptureKit dual-track transcriber, build apps/ios thin WKWebView shell (wrapping hosted Plan desk UI + native ReplayKit Broadcast Extension, Live Activities, Actionable Push, Siri Shortcuts).

## Phase 2 addendum: proposals to design, not decisions

These came from a second review of the Phase 1 plan (11 Dec 2026). They do not change Phase 1. They are input to the Phase 2 design, where each one is weighed and may be changed or dropped.

- **Global default orchestrator, and a split between orchestrator and worker.** Store global defaults (`default_orchestrator_profile`, `default_orchestrator_model`, `default_orchestrator_effort`) in `app_meta`. Per task, let the orchestrator's model and effort be set apart from the worker's, in an additive table.
- **Senior Orchestrator pre-review and a serialized merge queue.** Workers never merge to main.
  - **Single tasks:** the Senior Orchestrator reviews the diff against `plan.md` and `contracts.md` before the owner is notified. The owner merges pull requests into main. Auto-merge only when auto-done is explicitly on and the review and the tests pass.
  - **Plans with several subtasks (integration branch):** the Orchestrator creates a parent branch (`plan/<id>-<slug>`), workers branch off it, the Orchestrator reviews and merges subtasks into the parent one by one (resolving small conflicts and running the tests again), then opens ONE pull request into main for the owner.
  - **Parallel bake-offs:** the owner picks the winning variant. Only the winner merges into main, and the losing branches and worktrees are cleaned up automatically.

## Later, not in this plan

Three points of the addendum need the owner's decision when Phase 2 is designed. None of them is a default now.

1. **Auto-merge tied to auto-done.** Auto-done today lets Claude set a status. Making it also mean "merge into main" turns it into a permission to deploy, in every repository that deploys on push. It should be its own setting, per repository.
2. **Cleaning up losing bake-off branches automatically.** Phase 1's rule is that the runner never deletes a branch. Closing the losing pull requests and removing clean worktrees is safe. Deleting branches with unmerged commits should need the owner.
3. **Defaults in `app_meta`.** Phase 1 keeps the default profile in the runner's config on the Mac. Phase 2 should pick one home for defaults, not two.

Also later: cloud offload and `task_locality` (a spike on a supported unattended start comes first), and all of Phase 3.
