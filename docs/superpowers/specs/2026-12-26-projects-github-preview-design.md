# Missing projects, GitHub and one-click Preview (design)

Status: approved by the owner on 26 Dec 2026. Checked against the code by a fresh reviewer the same day. Mac app (`apps/desktop`), the runner, and one new call on the server. Two parts, built and released in this order:

1. **Projects and GitHub**: a project whose folder is gone, clone, add, publish, delete.
2. **Preview for every project**: Claude works out how a project starts.

## Why

- The owner deleted the folder of `old-website`. Plan desk still lists it like any other project, and everything in it fails with "is not there".
- Plan desk cannot get code from GitHub, although the owner's GitHub CLI is signed in on this Mac.
- Preview works for `trading-algorithms` only, because its command was written by hand. The owner wants one solution that starts any project.

## Decided with the owner (26 Dec 2026)

- A project whose folder does not exist is disabled, with two ways out: delete it from Plan desk, or clone it from GitHub.
- Plan desk uses the owner's GitHub CLI (`gh`) for cloning and more: **Add from GitHub** and **Publish to GitHub**.
- **Delete is for good**: the project's tasks and plans go too, in the Mac app and the web app. The app says first how many tasks go. GitHub is never touched.
- Preview gets **Let Claude set it up**. Nothing runs and nothing is created before the owner presses Start. Claude gets three tries, then it stops and says what is wrong.

## Goals

- A missing project says what is wrong and offers the ways out, on one screen.
- `old-website` can be back, or gone, in two clicks.
- `clickshield` and `private-transfer-dubrovnik` start in Preview, set up by the new button and not by hand.
- A project added later needs no help from outside the app.

## Non-goals

- Archiving a project, or getting a deleted one back.
- Deleting a project whose code is on this Mac. Settings has **Remove…** for "do not work on it here", which stays as it is.
- Deleting, renaming or changing anything on GitHub, apart from creating the one repository that Publish creates.
- Issues, reviews and Actions from GitHub in Plan desk.
- Two previews of the same project at the same time.
- Changing how `trading-algorithms` starts.

## Anti-goals

- An agent must not gain a way to clone, publish, delete a project, accept a plan, push to main or merge through anything built here.
- Work that exists only on this Mac must never be lost without a word: not the owner's folders, not an agent's copy.
- Preview must never reach a database that is not on this Mac without the owner being told first, by name.
- The web app gets no new button. A deleted project is simply not there any more.

## Approaches

| Question | Options | Decision |
|---|---|---|
| How does Preview learn to start a project? | **Claude reads the project once, and the command is saved.** Costs a little usage per project, works for any kind of project | **Chosen by the owner** |
| | Fixed rules (`npm run dev` and the like). Free and instant. Wrong for both projects that need it: `clickshield` needs a database and the API on port 3000, `private-transfer-dubrovnik`'s `dev` serves no page | Rejected |
| | A command by hand for each project. Exact, and help is needed for every new project | Rejected |
| How does Plan desk reach GitHub? | **The owner's `gh`.** Already signed in, already used for pull requests, no secret in Plan desk | **Chosen by the owner** |
| | A GitHub app or a token of its own. Works without `gh`; one more sign-in and one more secret to keep | Rejected |
| What does Delete do? | **Deletes the project with its tasks and plans** | **Chosen by the owner** |
| | Hides it and keeps the tasks. Safe, and an archive nobody asked for | Rejected |

## How it works today

- The projects this Mac serves are in `~/.plandesk/config.json` under `repos`, by name; a project's name is its folder's name. The app adds and removes them with the runner's commands (`add`, `new`, `remove`) and changes their settings over the runner's socket (`set` when it does not run). The running runner takes over a changed file. `remove` keeps no record of where the folder was.
- The runner tells the server which projects it serves (`hello`), and the server creates a project it does not know. Nothing on the server deletes a project, and `deleteTask` accepts drafts only.
- A task of a missing project is tried again every few minutes, and each time its worktree "could not be made".
- `apps/desktop/src/main/git.ts` calls `gh` for pull requests. `runner/doctor.ts` checks that it is there.
- Preview runs `repos.<name>.dev_command` in the folder looked at, and shows the first address on this Mac that the command prints.

---

# Part 1: Projects and GitHub

## When a project counts as missing

| The project | What its page offers |
|---|---|
| In this Mac's config; its folder is gone, or is no git repository | The screen below: clone, choose its folder, delete |
| Not in this Mac's config, and no folder of it is known here ("not on this Mac") | The same screen, without the sentence about a moved folder |
| Taken out with **Remove…** in Settings, and its folder is still there | "You took this project out of Plan desk on this Mac. Its folder is still at …" with **Add it again**. No clone and no delete: its code is here |

To tell the last two apart, the runner notes each project's folder and its `owner/name` on GitHub in `~/.plandesk/places.json`: while the folder is there, and after an add, a clone or a publish. The note stays after a Remove. For a project taken out before this existed, the app looks in the folder most projects are in, under the project's name.

The app looks whenever it asks for the runner's state, when its window comes to the front, and every 10 seconds while a missing project is shown. When the folder is back, the project works again without a click.

## What the owner sees

In the list, the name is grey and the second line says **Folder not found**. It can still be opened:

```
old-website isn't on this Mac
~/Leon/old-website was moved or deleted.

[ Clone from GitHub ]      someone/old-website, private
[ Choose its folder… ]     if you only moved it
[ Delete from Plan desk… ]
```

- **A project with tasks keeps its board.** The same three buttons are then a strip above it, because plans and results can still be read and answered.
- **Nothing that needs the code can start.** The project cannot be chosen for a new chat. In its old chats the message box is off and says why. Files, Changes, Terminal and Preview show the same screen in small.
- **The runner starts no step of it.** It reports the task as waiting, with "The folder of old-website is not on this Mac", and goes on by itself when the folder is back (one exception is under "Agents' old copies"). No attempt is used up, and nothing goes to the Problems page.

## Clone from GitHub

1. **Which repository.** The one noted in `places.json`. For a project with no note, the runner looks for a repository with exactly the project's name among those the owner can reach. One match is offered by name. With none or several, the button opens the list of **Add from GitHub** instead.
2. **Where.** The path in the config; for a project that is not on this Mac, the folder most projects are in, plus the project's name.
3. **How.** `gh repo clone` into a hidden folder beside the target, which is renamed when the clone is complete. A clone that fails or is cancelled leaves nothing. A target that exists and is not empty is refused.
4. **Settings stay**: test command, Preview command and the rest are still in the config.
5. **The runner looks again** at how the project hands in its work. It remembers the answer, and while the folder was gone that answer was "a branch".

While it runs, the screen says "Cloning…" with a Cancel button. The window can be used meanwhile.

## Choose its folder

The folder must be a git repository. When the project's repository on GitHub is known and the folder's is another one, the app asks first: "This folder is `x/y`, and the project was `a/b`. Use it anyway?" Then the path in the config is changed. `set` refuses to change a path, so this is a command of its own.

The project keeps its name when the folder is called something else. The app says so, because an agent the owner starts by hand goes by the folder's name and would make a second project.

## Agents' old copies

Each copy in `~/.plandesk/worktrees/<project>/` points at the repository it was made from, by path. **After a clone to the same path this is dangerous**: tried on 26 Dec 2026, an old copy and a new one with the same name shared one record in the new repository, and a commit made in the old copy landed on the new copy's branch.

So before the runner makes or uses any copy of a project, it checks that the copies there belong to the repository that is there now. This does not depend on which button was pressed: it also covers a clone typed in a terminal.

- **The repository was only moved**: `git worktree repair` connects them again, and everything goes on.
- **They belong to a repository that is gone**: each is moved to `~/.plandesk/set-aside/<project>-<date>/` and disconnected from git, by renaming its `.git` file. Nothing is deleted. The app says where they are.

What then happens to the work that was in them:

- **A chat** goes on in a new copy. The chat shows where its old files are, and its agent is told that they are not in the new copy.
- **A task that was being built** goes on by itself only when its branch is on GitHub, in a new session. When it is not, its commits are gone and an agent would believe they are there. The runner then holds the task like one the owner stopped: "Its work was only in the deleted folder. The files are in … Start it to build it again." The Start button that is there today begins the step in a new session.

## Delete from Plan desk

Offered only on the screen above. A dialog says what goes:

```
Delete old-website from Plan desk?

12 tasks with their plans, messages and pictures are deleted for good,
here and in the web app. 3 of them are not finished.
Its 2 chats go too. What agents left in their copies goes to the Trash.
The repository on GitHub stays.

[ Go back ]   [ Delete 12 tasks ]
```

With no tasks and no chats it is one sentence and **Delete**.

**First it checks, and changes nothing**: the server knows this call, the number of tasks is the one shown, and none of the project's chats has an agent working. Otherwise the dialog says what is in the way.

Then, in this order:

1. Take the project out of the config (if it is there), and wait until the server knows that this Mac does not serve it.
2. Delete it on the server. **If this does not go through, for any reason, the project's entry goes back into the config as it was**, with all its settings.
3. Close its chats, and move its copies and its set-aside copies to the Trash. What cannot be done now is noted and finished at the next start of the app, because the project has no screen any more to try again from.

**On the server**: `DELETE /api/projects/:name?tasks=<n>`, among the owner's own calls: on the hosted server it needs the owner's sign-in, like the rest of `/api`. No MCP tool and no runner token reaches it. In one transaction it deletes the project and its tasks in every status, and after it the uploaded pictures. It refuses, in words:

- when `n` is not the number of tasks now (something was added since the dialog opened: the app shows the new number);
- when a connected runner serves the project (it would be back at the next heartbeat).

**Numbers of deleted tasks are not given out again.** Today the next task gets the highest number plus one, so after a delete a new task could get a deleted one's number, and with it the old one's past runs on this Mac and any agent session still open on it. The server keeps the highest number ever given out and goes on from there.

An agent session that calls `register_project` with that name later makes a new, empty project. That is right: somebody works on it again.

## Add from GitHub

**+** beside Projects opens New project, which gets a second tab, **From GitHub**. Settings, Repositories, gets the same button.

- A list of the repositories the owner can reach (their own, shared with them, their organizations'), newest first, with a search field: name, private or public, last change. One that is already on this Mac says so and opens instead.
- Choosing one shows the folder it goes to, which can be changed, and **Clone and add**. It is cloned as above, then served as `add` does. A name that another project has asks for another folder name.

## Publish to GitHub

For a project on this Mac without a remote (`origin`), in Settings and in the Changes tab of the project's own folder:

```
Publish notes-app to GitHub?

Creates the private repository [ someone ▾ ] / notes-app
and pushes the branch main to it, with 1 commit.
2 files are not committed and stay on this Mac only.
From then on, agents hand in their work here as pull requests.

[ Go back ]   [ Publish ]
```

- Always private. The owner can choose one of their organizations.
- The last line is there because the runner decides by the remote: pull requests when it is on GitHub. It is left out when the project's setting says otherwise. The runner looks at the remote again right after publishing, so the line is true at once.
- When committed files look like secrets (`runner/secretFiles.ts`), the dialog names them and the button says **Publish anyway**.
- When the repository was created and the push failed, the app says exactly that, and **Try again** only pushes.

## The connection to GitHub

- Settings gets a **GitHub** line: "Signed in as someone, with the GitHub CLI", or what is wrong: not installed (`brew install gh`), or signed out (`gh auth login`), with the command to copy and **Check again**. The buttons above say the same instead of failing.
- Plan desk never reads, shows or keeps the token.
- All of it are commands of the runner's program (`github`, `clone`, `locate`, `publish`) that the app starts, as `add` and `new` are today. They are not on the runner's socket and not among Plan desk's MCP tools. Started by an agent's shell they refuse: the runner marks the environment of every agent it starts, and these commands look for that mark.
- **The limit of that**: an agent's shell can already run `gh` with the owner's sign-in. The guard refuses merging and pushing elsewhere, and nothing here widens it. Like the guard, the mark stops an agent that does it by mistake, not one set on getting around it; taking GitHub write access away from agents is Phase 2, Release 2.

---

# Part 2: Preview for every project

## What the owner sees

```
How does clickshield start?

[ Let Claude set it up ]   or type a command: [ npm run dev ]
```

While Claude reads: "Claude is reading the project" with a Stop button. Then:

```
Claude found this:
  Starts the API and the website.
  Will create: a local database "clickshield", with its tables
  Opens: http://localhost:4200
  Command: …the whole command, as it will run…

[ Start ]   [ Change ]
```

- **Start** runs it in the folder looked at. Output shows as today.
- **When the page answers, the command is saved** for the project, and from then on Start works without Claude.
- **When it does not**, Claude gets the command and the end of its output, and the screen shows what was wrong and the changed command. The owner presses Start again: a changed command never runs by itself. After the third failure it stops, says in one or two sentences what is wrong, and keeps the last command to change by hand.
- **When there is nothing to start**, it says so: "notes-app has no code yet, only README.md and PROMPT.md."
- **Set up again…** is beside Start afterwards, for when a project changes. It uses the same three tries, and the saved command stays until a new one worked.

## What Claude is asked, and what it may do

- A command of the runner's program (`preview-setup`), with the account Plan desk uses by default, Sonnet, and a limit of 5 minutes.
- It **only reads**: the tools Read, Glob and Grep, in the folder looked at. No shell, no editing, no network, no tool servers. The project's own hooks and settings are not loaded. Secret files (`.env`, keys, credentials) are refused; `.env.example` and the like, which only document the names, are allowed.
- It answers in a fixed form: what starts, what gets created, the command, the address of the page, or why there is nothing to start.
- It is told the rules for the command:
  - Everything local. Databases only on this Mac, never an address of a server, never cloud credentials. What needs a missing key stays off.
  - Safe to run again: create the database only when it is missing, and install packages only when they are missing or older than the lockfile. So it also works in an agent's fresh copy.
  - Stays in the foreground, so that Stop ends all of it. Listens on this Mac only.
  - One local database per project, whichever copy is looked at. The screen says so when there is one: a preview of an agent's copy with a new database change also changes what the owner's own preview sees. A database that is there already is used, never emptied.
  - No `sudo`, no global installs, no git commands, no deploys, nothing deleted.
  - Uses what is on this Mac. It is told which of node, python3, docker, psql and the like are installed, and whether Postgres runs.

**These rules are instructions, not a wall.** The wall is the owner's Start. To help, the app marks a command that names an address outside this Mac, or uses `sudo` or `rm`, with a line that says so.

## A database that is not on this Mac

A project's `.env` can hold a production database address, and many apps load that file by themselves. Claude may not read it, so the app does, on this Mac, before every start:

- It looks at the `.env` files in the folder and at the command. A variable whose value is the address of a database on another machine is named, never its value: "`.env` sets DATABASE_URL to a database that is not on this Mac."
- A variable that the command sets to something local itself is fine.
- Otherwise Claude is told the variable's name, so that its command can set a local one. If it stays, Start becomes **Start anyway**, and the app remembers that answer for this variable until the file changes.

It covers commands typed by hand too. It knows the usual kinds of database addresses (Postgres, MySQL, MongoDB, Redis), not every way to reach a server.

## When a page counts as there

- A new project setting, `dev_address`, holds the page's address. It can be changed in Settings, beside the command. With it, Preview asks that address until it answers, instead of taking the first address printed; a project with an API and a website often prints the API's first. Without it (`trading-algorithms`), everything stays as it is.
- It is there when the address answers with a status below 400. If it answers with something else, the page is shown anyway with **Keep this command** and **Let Claude fix it**.
- It failed when the command ended first, or when nothing answered and nothing was printed for 3 minutes, or after 15 minutes at the most.
- **The port is checked first.** If another Preview of this project has it, the app offers **Stop that one and start this**. If another program has it, the app names it and starts nothing.

---

# For both parts

## Errors

Every failure says what happened and what to do, in the place where the button was. Nothing half done stays: no partial folder, no config entry without a folder, no saved command that never worked.

## Tests

Written before the code, as everywhere in this repository.

- **Server**: delete with every kind of task, pictures and links between tasks; the wrong number; a runner that serves it; not signed in; not through MCP or a runner's token; the next task's number after a delete.
- **Runner**, with a stand-in `gh` that clones from a local folder: clone, cancel, a failed clone, a target that is taken, publish and the second try, held tasks that go on, and pull requests right after a clone and right after a publish. Old copies with real git: a moved repository, a new clone at the same path, and **a commit in a set-aside copy that reaches no branch**. A task whose work is gone waits for the owner. The commands refuse when an agent starts them.
- **App**, in the real app with stand-ins for `gh` and `claude`: every screen above, a project that disappears and comes back while the app is open, a delete that the server refuses and that leaves every setting as it was, three failed tries, a command that never runs before Start, and a `.env` with a database elsewhere.
- **By hand, on real projects**: clone `old-website` into a scratch folder and settings, not the owner's. Set up `clickshield` and `private-transfer-dubrovnik` with the button, first in temporary clones. For `clickshield` this creates a local database named `clickshield` on the Postgres that already runs here.

## Proved before building on it (26 Dec 2026, on temporary clones)

1. **Claude, reading only, finds a command that works.** `private-transfer-dubrovnik`: first try, page after 4 s. `clickshield`: second try, website and API both answer after 10 s; the first failed on an option lost between npm scripts and on Angular's demand for Node 24.15 (this Mac has 24.10). `notes-app`: "nothing to start". Each reading took 7 to 40 s.
   - `.env` was refused to Read, to Grep, and by a path around it. Its contents were in no answer.
   - With `--allowedTools Read,Glob,Grep` Claude could read outside the folder. **Without that option, and with `--permission-mode dontAsk`, only the folder looked at can be read**: that is how it is started.
   - Two rules more for the command: packages are installed from the lockfile (`npm ci`), so no tracked file changes; and an option after `--` does not reach a script called by another script.
2. **`gh` never stops to ask** when it is started without a terminal: `gh repo clone` works (30 MB in 7 s), a repository that is not there and a name that is taken end at once with a sentence. Publishing makes the repository with `gh repo create` and pushes in a step of its own, so that **Try again** can only push.

## Release

- Each part on a branch of its own, reviewed by a fresh reviewer, merged to `main` when the owner says so. Part 1 changes the server, and every push to `main` deploys it.
- The app and the runner are built and restarted on this Mac after each part.
- A server that is older than the app has no delete call. The app then says "Update Plan desk's server first".

## Builder's calls

Decided here and not by the owner, to be corrected while reading:

- **Choose its folder…** as a third way out, for a folder that was only moved, and **Add it again** for a project that was taken out in Settings.
- A project with tasks keeps its board, with the buttons above it.
- Agents' old copies are set aside after a clone, and go to the Trash with a delete.
- A task whose work was only in the deleted folder waits for the owner's Start.
- Publish is always private.
- Every changed Preview command needs Start again, also the second and third.
- One local database per project, not one per copy.
- A database that is not on this Mac makes Start into **Start anyway**. It does not forbid it.
- Sonnet for the setup, 5 minutes to read, 3 minutes of silence before a start counts as failed.

Left to the builder: names and shapes of commands, calls and types, how files are split, exact wording, and the look, which follows the app as it is.
