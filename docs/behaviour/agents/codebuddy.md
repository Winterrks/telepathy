# WorkBuddy Code (formerly CodeBuddy Code)

telepathy installs in WorkBuddy Code, Tencent's coding CLI, as a plugin. Tencent renamed it from CodeBuddy Code; the
command is still `codebuddy`, and telepathy calls it `codebuddy` too. The desktop app is [WorkBuddy](workbuddy.md).
 Messages arrive as messages of their own, in
an idle session and in the middle of a turn.

## Install

```sh
codebuddy plugin marketplace add Winterrks/telepathy
codebuddy plugin install telepathy@telepathy
```

Update: `codebuddy plugin marketplace update telepathy && codebuddy plugin update telepathy@telepathy`. Tested with
version 2.192.0.

## How it receives

| Agent | How it receives a message | Tested live |
|---|---|---|
| **WorkBuddy Code** | Wakes an idle session (MCP channel); mid-turn, after the running tool call | Headless (`-p`) with a stand-in model; the terminal window not yet |

| Piece | Mechanism |
|---|---|
| Waking and mid-turn | telepathy's MCP server is a channel (`claude/channel`): each message is a `notifications/claude/channel`, which CodeBuddy turns into a user message |
| When the channel is closed | `--channels` can leave telepathy out, and CodeBuddy then drops the message without saying so. telepathy looks for each one in the session's transcript. If an idle session doesn't show it within 10 seconds (`TELEPATHY_CHANNEL_LAND_MS`), the hooks take over: messages arrive at the next turn |

## As an agent

`start_agent` with `harness: "codebuddy"` and `telepathy run codebuddy` use its ACP mode (`codebuddy --acp`). That needs
CodeBuddy to be signed in; until then the start fails with CodeBuddy's own words, `Authentication required`. A signed-in
run hasn't been tested.
