# WorkBuddy

telepathy installs in WorkBuddy, Tencent's desktop app, as a plugin. A message from another session starts a turn in a
task that is idle, and reaches a working one after its next tool call.

## Install

```sh
telepathy install --only workbuddy
```

WorkBuddy has no command of its own. The app carries CodeBuddy's CLI, and telepathy runs that with the app's config
folder. The international app (`WorkBuddy AI.app`, `~/.workbuddy-ai`) and the mainland one (`WorkBuddy.app`,
`~/.workbuddy`) are both found in Applications. Quit and reopen the app once after the first install: it loads a
plugin's tools when it starts. By hand:

```sh
CODEBUDDY_FORCE_LITE_WB_BUNDLE=1 CODEBUDDY_CONFIG_DIR=~/.workbuddy-ai "/Applications/WorkBuddy AI.app/Contents/Resources/app.asar.unpacked/cli/bin/codebuddy" plugin marketplace add Winterrks/telepathy
CODEBUDDY_FORCE_LITE_WB_BUNDLE=1 CODEBUDDY_CONFIG_DIR=~/.workbuddy-ai "/Applications/WorkBuddy AI.app/Contents/Resources/app.asar.unpacked/cli/bin/codebuddy" plugin install telepathy@telepathy --scope user
```

`telepathy update` updates it. Tested with WorkBuddy AI 5.13.4 on macOS, in Code mode. The mainland app has the same
engine and is handled the same way, but hasn't been run.

## How it receives

| Agent | How it receives a message | Tested live |
|---|---|---|
| **WorkBuddy** | Wakes an idle task (its Stop hook waits for the message); mid-turn, after its next tool call | ✅ international app, Code mode |

Every task is a session of its own, `workbuddy:<folder>-<suffix>`. All of them run in one process of the app, so a
tool call is matched to its task by the `workbuddy.ai/conversationId` the app sends with it.

| Piece | Mechanism |
|---|---|
| Waking an idle task | The Stop hook doesn't answer until a message arrives, for up to a day. Its `decision: block` then starts the next turn with the message, and WorkBuddy runs the hook again when that turn ends. The model does nothing for it and it uses no credits |
| Mid-turn | The PostToolUse hook adds the message to the tool's result |
| Confirming delivery | The task's own transcript, which WorkBuddy names in every hook |

## Which tasks wait

Only Code tasks that somebody opened. A Work task ends its turns normally, and so does a scheduled one, which has to
end to hand over its result. Both can still send messages, and get one that arrives while they work. The hooks don't say
which kind a task is, so telepathy reads that from the app's own task list (`workbuddy.db`, read-only, with macOS's
`sqlite3`). If it can't be read, the task counts as a Code task.

## While a task waits

- **It shows "Thinking"** with a spinner between turns, and quitting the app asks whether to quit although tasks are
  running. WorkBuddy has no other way to keep an idle task reachable: it drops MCP channel messages, doesn't carry out
  `asyncRewake`, and runs only commands in the background, not tools.
- **You can type as usual.** WorkBuddy queues what you send behind the running turn, so telepathy ends its wait the
  moment something is queued, and your message is the next turn.
- **The stop button** ends the wait, or the turn. The task then can't be woken until your next prompt, and a sender is
  told that at once.
- **Quitting the app** ends every wait. After a restart a task can be woken again from your first prompt in it.
- **`set_waiter`** is a switch, not something the agent has to call: waiting is on in every task from the start.
  Ask the agent to turn it off and that task ends its turns normally. Senders are told it can't be woken while idle.
  There is no switch for all tasks at once.

What you typed and the stop button are read from the app's own files (`user-display/<task>.json`,
`logs/daemon.log`), which aren't documented interfaces. If the first one changes, telepathy stops waiting rather than
hold up what you typed.

## Starting agents

`start_agent` works in a task like in any other session: the agent's report wakes the task. WorkBuddy itself can't be
started as an agent, because it is a desktop app without an ACP mode. Tencent's CLI, [WorkBuddy Code (formerly CodeBuddy Code)](codebuddy.md), can.
