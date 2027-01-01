# A chat and your tasks: design

Approved on 2027-01-01.

## Context

The owner asked a chat in the desktop app: "You can close tasks that are already done." It could not, for two reasons:

1. **The chat's account was not signed in to Plan desk.** Each Claude account signs in to the `pm` tool server by itself. A task's run notices when that is missing (`troubleOf` in `runner/loop.ts`); a chat did not. The agent then worked out from notes three weeks old what might be done.
2. **No tool marks a task done because the owner asks for it.** That is on purpose: only the owner marks tasks done, or allows it task by task.

**The owner decided:** the rule stays. The agent proposes, and the owner marks the tasks done with one press, on a card in the chat.

## What you will see

**An account that is not connected.** Before the agent reads the first message, the chat says:

> The claude account is not signed in to Plan desk, so this agent cannot see your tasks. Sign it in once in a terminal, then send your next message: `env -u CLAUDE_CONFIG_DIR claude mcp login pm`

- It says so once, not with each message, and says "is connected to Plan desk now" when that changed.
- The agent is told before it reads the message: it says that it cannot see the tasks, and does not guess.
- Two more cases have words of their own: the account does not know Plan desk's server at all (the command adds it), and Plan desk does not answer.

**Tasks that look done.** The agent looks at the tasks as they are now, then shows a card:

```
The agent thinks these are done. Untick what is not.
☑ #26 PM app running on the server         Open
      You confirmed it, and it has been monitored since.
☐ #22 Mac disk nearly full                 Open
      The cleanup is done.
      You have 1 comment you haven't sent: Claude won't see it.
  #14 Support and resistance zones         Open
      Building: only a task that waits for your review can be marked done.
[Mark done]
```

- Title and state come from Plan desk, with the owner's sign-in, never from the agent. Only the reason is the agent's.
- Ticked from the start: what can be marked done, has nothing unsent and waits for no check of Claude's.
- What the owner ticked or unticked stays so when they open a task from the card and come back. The press looks at the tasks once more: if one is not any more what the card says, nothing is marked and the card shows it as it is now.
- After the press the card shows what is done, the chat says "You marked #26 done.", and the agent hears of it with the next message.
- Only the newest card of a chat can be pressed.

## Approach

- **Is it connected?** The CLI answers `mcp_status` on its two-way line before the first message (seen with 2.1.358: `connected`, `needs-auth`, `pending`, `failed`). `pending` is asked again for five seconds at most; after that Plan desk counts as not answering. Each turn's `init` line says it too. A CLI without `mcp_status` changes nothing: the chat goes on, and the `init` line tells.
- **Signed in meanwhile:** while an account is not connected, its CLI is asked to connect again (`mcp_reconnect`) before each message, unless the agent is at work. It finds a sign-in made in another terminal, and a server added there, within 50 ms (tried with 2.1.358). Starting the CLI again would find them too, but ends what the agent left running, such as a dev server.
- **No button that signs in:** `claude mcp login` refuses to run without a terminal.
- **The card's tool** is the chat's own, `suggest_done` of the server `plandesk-chat`: a small program of the runner that each chat's CLI starts (`runner/chat/tools.ts`). Plan desk's own `pm` server is not it, as every other Claude session would see a tool there whose card is only in this app. The tool changes nothing and knows nothing; the runner writes the call into the chat's feed as a `suggest` entry, and the page makes the card of that.
- **Marking done** is the call of the task page's button, `POST /api/tasks/<id>/done`, from the page through the main process. The runner only writes down that it happened (`POST /chats/<id>/done` on its socket).
- What counts as unsent is worked out in one place for the card and for the task page (`web/src/unsent.ts`).

## Not in it

Closing a task as "won't do", and marking a task done that does not wait for a review: both stay on the task's page. The account picker does not say which accounts are connected. For an account with `strict_mcp`, which gets its tool servers from the runner only, the note's `mcp login` needs the server added to the account first.
