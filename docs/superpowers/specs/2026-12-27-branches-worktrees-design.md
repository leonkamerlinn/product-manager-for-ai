# Branches and worktrees in the editor: design

Approved on 2026-12-27.

## Context

In the code side of the desktop app you cannot see well where you are. The branch is a grey text in the Files tab, only while a file is open ("Your own folder, branch main"). There is no list of branches, no list of worktrees, and worktrees made outside Plan desk (by Claude Code in a terminal, or by hand) cannot be opened at all.

Wanted: a git icon that always says which branch and which worktree you are on, and opens a list of both.

**The owner decided:** a click on a branch switches your own folder to it. Every worktree opens in the editor, also those made outside Plan desk.

## What you will see

A line at the bottom of the code side, on all four tabs (Changes, Files, Terminal, Preview). All of it is one button:

```
│ ⎇ feat/new-header   10 behind          Your own folder ▴ │
│ ⎇ pm/33-one-check                     Task 33's worktree ▴ │
```

A click, or **⌘B** (View → Branches and worktrees…), opens the list above it, with the cursor in the search field:

```
┌──────────────────────────────────────────────────────┐
│ Find a branch or worktree                            │
│ Worktrees                                            │
│ ✓ Your own folder                     feat/new-header│
│   Task 33  One check for the CSS      pm/33-one-check│
│   try-css  ~/code/shop/.worktrees/try-css     try-css│
│ Branches                                             │
│ ✓ feat/new-header                             3 days │
│   main                                       5 weeks │
│   pm/33-one-check                 Task 33's worktree │
│ On the remote only                                   │
│   feat/old-idea                         origin, 7 wk │
└──────────────────────────────────────────────────────┘
```

- **Worktree clicked:** a chat's or a task's opens that chat or task. Any other one is shown on the right: files, changes, terminal, preview. Files you have open, and what you typed, stay with each worktree. "Your own folder" brings you back.
- **Branch clicked:** your own folder switches, and a note says "You are on main now. Your 3 uncommitted changes came along."
  - Git would overwrite something: nothing happens, and the note names the files.
  - Typed and not saved: it asks first, **Save and switch** or **Go back**.
  - The branch is open in another worktree: the click opens that worktree (git allows a branch in one place only).
  - On the remote only: a local branch is made that follows it.
- **In any other worktree** (an agent's, or one from outside) branches do not switch, because somebody works there. The list says so: "This worktree stays on its branch. Open your own folder to switch."
- Keyboard: type to filter, ↑ ↓, Enter, Esc. Long names are cut, with the whole name on hover.
- No branch (detached): "No branch, at 1a2b3c4".

**Not in it:** making, deleting or merging branches, fetch, pull, push, removing worktrees. "Behind" and the remote's branches are as of the last fetch, and the hover text says so.

## Approach

`Place` (`{project, chat?, task?}`) is how the page names a folder; the main process works out the path, so the page can ask for no other folder. That rule stays: `Place` gets `tree?: string`, **git's own name of a worktree** (its folder in `.git/worktrees/`), never a path. The main process accepts it only when both sides point at each other (`.git/worktrees/<name>/gitdir` and the worktree's `.git` file). Files, search, terminal, preview and changes then work there without changes of their own, as they all go through `folderOf`.

## Files (all in `apps/desktop/` unless said)

| File | Change |
|---|---|
| `src/shared/place.ts` (new) | one `keyOf(place)` and `isOwn(place)`, instead of the copies in `main/calls.ts`, `renderer/desk.ts`, `renderer/openFiles.ts` and the `chat === undefined && task === undefined` checks |
| `src/shared/bridge.ts` | `Place.tree`; types `Branches`, `Worktree`, `Branch`; calls `branches`, `switchBranch`; `folder()` also gives `head`, `ahead`, `behind`; `MenuAction` `'branches'` |
| `src/main/trees.ts` (new) | `treesOf(repo)`: name and path of each worktree, read from git's files, synchronous |
| `src/main/folders.ts` | `folderOf` knows `tree`; one that is an agent's copy becomes its `chat`/`task`, so a folder has one key |
| `src/main/git.ts` | `where`, `branches`, `switchBranch` in `ownersGit`, on the existing `run` and `safeGitArgs` |
| `runner/worktree.ts` | export `worktrees()`, and let it also give `head`, `gone`, `bare` |
| `src/main/calls.ts`, `src/main/menus.ts` | the calls, the menu item; `endAll` also ends what runs in `tree` places |
| `src/renderer/BranchBar.tsx`, `Branches.tsx` (new) | the line and the list |
| `src/renderer/RightPane.tsx`, `App.tsx`, `route.ts`, `view.ts`, `parts.tsx`, `styles.css` | the line under `#body`; `placeOf` with the worktree that is looked at; icons `branch`, `check` |
| `src/renderer/FilesPane.tsx`, `Changes.tsx`, `PreviewPane.tsx`, `src/main/previewing.ts` | texts that say "your own folder" also for another worktree; the file's bar shows its path instead of the branch |

Reused: `Dialog` in `parts.tsx` (keyboard trap, Esc, focus back, and it makes the preview's page give way), `rank` in `fuzzy.ts`, the list pattern of `QuickOpen.tsx`, `onPlace`/`watchFolder` (already tells of a branch switch), `code.unsavedIn`/`code.save`, `useSettled` against double clicks, `api.tasks` for the titles of tasks.

## Tasks (each: failing test, code, green, commit)

Work happens in a git worktree on `feature/branches-worktrees`. This design goes into `docs/superpowers/specs/` first, with made-up project names, because the repository is public.

1. **One key for a place.** `place.ts`, used everywhere. Test: own, chat, task and tree keys differ, also for a worktree called `chat-3`.
2. **Worktrees as places.** `treesOf`, `folderOf`. Tests (`tests/trees.test.ts`): a worktree inside and outside the repository; a project that is a subfolder, or is itself a linked worktree (then the main checkout is `tree: '.'`); a forged `gitdir` that leads elsewhere, `..` and `/` in the name are refused; an agent's copy gives its chat or task; a worktree that is gone gives the own folder.
3. **Reading.** `where(folder)` and `branches(folder)`. One `git for-each-ref` for all branches, sorted by date; a remote branch is listed only when there is no local one of its name; `origin/HEAD` is left out. Tests in `tests/git.test.ts`: no upstream, upstream gone, ahead and behind, detached, no commit yet, `/` in names, two remotes, a worktree whose folder is gone, and that no program named by the repository starts.
4. **Switching.** `switchBranch(folder, { name, remote })`, own folder only, with `git switch --no-guess`, or `git switch -c <name> --track <remote>/<name>`, limit 10 minutes. Refused in words, with nothing changed:
   - files that would be overwritten, tracked or not, by name (up to five);
   - a merge or rebase that is under way;
   - no branch, and the newest commit is on none: it would be lost from sight;
   - the repository's own settings put a program on its files (git-crypt, for example): Plan desk does not run it, and files would come out unreadable. LFS is fine.
5. **The line and the list.** `placeOf` with `looking` (worktree by project, in `view.ts`, not kept over a restart). From a chat or task, a click on "Your own folder" or an outside worktree goes to the project's page. The worktree on screen disappears: back to the own folder, with a note. Real-app test `tests/app/branches.test.ts` with `drive()`: every bullet of "What you will see", ⌘B from each tab and from Settings, over a running preview, 200 branches (60 shown, "Type to see more"), names of 100 letters, a narrow window, light and dark pictures that I look at.
6. **Texts, README, whole check, review.** The README's part on the right side. Then one review of the whole branch by a fresh agent, and its important findings fixed with a failing test first.

## Review focus

1. A switch while the terminal, the preview or an unsaved file is open in the same folder.
2. Two quick clicks on two branches: only one switch runs.
3. A chat whose copy is not made yet shows your own folder: the line says so, and a switch is of your folder.
4. A worktree removed in a terminal while it is on screen, with something typed.
5. Deleting or removing a project while an outside worktree of it has a terminal or preview running: they end, the worktree stays on the disk.

## Rules that stay

Nothing is fetched or pushed. Hooks of the repository do not run. No worktree or branch is ever removed. Tests use made-up repositories, never real projects, the owner's `~/.plandesk` or GitHub. No names of the owner's projects in code, tests, docs or commits. Plain words, no em dashes.

## Verification

- Root suite (`all.sh`, 7 parts at once), root typecheck and web build; in `apps/desktop`: `npm test`, typecheck, build, and the real-app tests (`branches`, `editor`, `preview`, `projects`); the desktop unit tests on Linux in Docker, as GitHub runs them.
- `branches()` run once, reading only, against real projects, compared with `git branch` and `git worktree list`. Switching is tried on copies only.
- Pictures of the line and the list: light, dark, narrow, long names.
- The owner is asked before merging into `main`, pushing (this also deploys the hosted Plan desk) and reopening the app. The runner restarts too, because `runner/worktree.ts` changes.
