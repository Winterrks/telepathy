# Codex

telepathy installs in the Codex CLI as a plugin with four hooks. A message is queued into the running TUI with
`codex queue`, and a busy Codex gets it in its running turn: it reads it after its current step.

## Install

```sh
codex plugin marketplace add Winterrks/telepathy && codex plugin add telepathy@telepathy
```

Then open `/hooks` in a Codex session and approve telepathy's four hooks (press `t` to trust all), or run
`telepathy setup`, which approves them through Codex's own app-server API (`hooks/list`, then `config/batchWrite`;
telepathy reads `config.toml` but never edits it). Codex 0.166 and later fold the plugin's files into each hook's hash, so
every telepathy update leaves the hooks "modified" and Codex stops running them until they are approved again.
`telepathy update` and the daily auto-update re-approve the hooks you had approved before; a hook you never approved
is left for you or `telepathy setup`. When Codex's shared background server is running, the approval goes through it,
which reloads the sessions it runs: an open session picks up the new approval instead of failing every hook with
"plugin contents changed; hook approval required" until it restarts.

PostToolUse and UserPromptSubmit hand messages over during a turn and with your next prompt; without them, a busy
Codex gets a message only when its turn ends. PermissionRequest only records that a permission prompt is waiting for
you, so other sessions know why Codex isn't answering; it never answers a prompt, and without it nothing else changes.

## Update

Run `telepathy update`; auto-update does the same once a day.

Codex stops running a plugin's hooks as soon as the plugin's files change, until the new files are approved. telepathy
approves them again after its own update, but a session that is already open takes that only from inside its own
process. telepathy reaches the sessions in Codex's shared background server (every terminal `codex`), not the ones in
the ChatGPT app or a `codex --no-daemon`. There, messages would wait for the turn to end until the app restarts. So:

- **Codex stays on the release it has.** A marketplace added as `Winterrks/telepathy` follows the newest commit, and
  Codex replaces the plugin by itself soon after a release. The first `telepathy update`, `telepathy setup` or
  auto-update sets it to the installed release's tag (`--ref v…`), which Codex leaves alone. A fork, a local folder or
  a ref you chose is not changed.
- **An update waits for open sessions.** While a session in the ChatGPT app or a `--no-daemon` window was used in the
  last 24 hours, Codex's copy stays as it is and the update says so. Auto-update then looks again every hour. After a
  week it goes ahead anyway. To update at once, quit the app and run `telepathy update`, or run
  `telepathy update --force` and restart the app afterwards.

`codex plugin marketplace upgrade telepathy` does nothing once the release is fixed.

Needs Codex CLI 0.149 or newer (tested with 0.161, whose terminal sessions all run in one shared background daemon that Codex replaces when it updates; telepathy tells them apart by thread, so a session keeps its address
across those updates and across `codex resume`).

## How it receives

| Agent | How it receives a message | Tested live |
|---|---|---|
| **Codex CLI** | Wakes an idle session (`codex queue`); mid-turn, into the running turn, or after its next tool call | ✅ |

What these mean is under [Supported agents](README.md#supported-agents).

| Piece | Mechanism |
|---|---|
| Codex receives | `codex queue`, the Codex CLI's own "queue a message for an existing session". The running TUI picks it up within about 10 s. During a turn, the PostToolUse hook hands the message over from the inbox and removes it from the queue (`thread/queue/delete` on a short-lived `codex app-server`) |

## Which sessions are listed

A launched TUI is listed as soon as the process is up, before any prompt, as `no thread yet`. A send then fails
immediately and writes nothing: Codex's MCP server and SessionStart run per thread, and a side `thread/start` would
not be the composer on screen. Only an interactive TUI is listed (bare `codex`, a prompt, `codex resume`,
`codex fork`, plus global flags). The ChatGPT app's `exec-server` helper is not a session, and neither is a TUI whose
parent is an app bundle. A listed TUI keeps the `CODEX_HOME` it was started with, so a send queues in that home.
`codex resume <id>` is that thread immediately, so a send can be queued. After the first prompt, SessionStart binds
the same name to the thread. Without the hooks, a thread becomes deliverable once it has called a telepathy tool.

## A launched Codex is listed before its first prompt

The row is `no thread yet`. A send fails immediately (`Message failed: … has no thread yet; prompt it once`) and
nothing is written or queued. `codex resume <id>` is already that thread, keeps the name from the last time that
thread was seen, and can be queued under the same 110s confirm rules as any other thread. A bare `codex resume` stays
`no thread yet` until SessionStart reports the id. Two windows in the same directory stay two rows until each one has
a thread id.

## A busy Codex gets messages in its running turn

A terminal `codex` runs its turns in Codex's shared background server (the app-server daemon). A message to it
mid-turn goes into that turn through the same server (`codex app-server proxy`, then `turn/steer` on the turn its log
says is running), and the model reads it after its current step. It counts once the message is in the thread's log,
which is usually within a second or two. A session started with `codex --no-daemon`, a Codex without the daemon, or a
message the log doesn't show within 5 seconds goes the ways below instead.

The PostToolUse hook appends the message to the tool result. That is the mid-turn path. `codex queue` only runs the
message after the turn ends, so it is the fallback when no further tool call happens. Whichever comes first wins: a
message handed over mid-turn (or read with `read_messages`) is taken back out of Codex's queue, so it doesn't arrive
twice. Without the PostToolUse hook approved, messages wait for the turn to end.

A Codex started with `start_agent` runs under codex-acp, which takes a message into the running turn at once
(`_session/steering`). The host counts it delivered when the message is in the thread's rollout, and sends it as the
next prompt if Codex dropped it. See [Subagents](../subagents.md).

## An interrupted Codex does not get the queue

After you interrupt a turn (Esc), Codex leaves queued messages paused and does not start them, including after
`codex resume`, until you prompt it. A send while that status holds fails immediately
(`Message failed: … is interrupted, so its queue will not run this. Nothing was left for a later prompt.`) and writes
nothing. The next prompt is not this call, so the confirm window is not spent waiting. `list_peers` and ListAgents
show the session as interrupted.

## The tool timeout

Codex's MCP server in this plugin is named `bridge`, so the tool timeout key is
`plugins."telepathy@telepathy".mcp_servers.bridge.tool_timeout_sec`. `send_message` waits up to 110 seconds (100s,
then 10s), counted from the start of the tool call so listing before the wait counts against it, and returns as soon
as that grace period ends. That stays inside Claude Code's about-120s move of a live tool call to the background. A
value read from `config.toml` or from a `-c` override on the Codex process is trusted. When that effective value is
below 110, the note names the key. When the file is readable and neither place shows the key, the note says the value
could not be verified, once per session, and does not claim the key is unset. A note that Codex has not approved its
hooks is shown only when no telepathy hook has fired for that session.

The other setup notes are in [Messages](../messages.md#setup-notes). Codex's statuses (busy, idle, interrupted,
waiting) are in [Statuses](../sessions.md#statuses).

## As a subagent

`start_agent(harness: "codex")` and `telepathy run codex` use `codex-acp` from `@agentclientprotocol/codex-acp`,
which runs Codex's own app-server, so it reads `~/.codex/config.toml` as your Codex CLI does. The agent runs in
Codex's "Auto review" mode (`agent`): Codex asks only about actions it finds unsafe, and those come to the parent.
Zed's earlier `@zed-industries/codex-acp` bundled its own, older Codex, which could refuse to start on a setting the
CLI reads (an `[agents]` table, for one). `telepathy setup` and `telepathy update` replace it.
