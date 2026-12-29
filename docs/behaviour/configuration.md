# Configuration and troubleshooting

## Environment variables

| Variable | Effect |
|---|---|
| `TELEPATHY_DEBUG=1` | Log hook, server, monitor and plugin activity to `~/.telepathy/debug.log` |
| `TELEPATHY_HOME` | State directory (default `~/.telepathy`) |
| `TELEPATHY_CODEX_BIN` | Path to the `codex` binary if it isn't on `PATH` |
| `TELEPATHY_WAKE_DEBOUNCE_MS` | How long a webhook burst waits after the last message. Default 400. The wait is also capped at 1.5 seconds after the first message |

Others, each described where it applies:

| Variable | Effect |
|---|---|
| `TELEPATHY_ORGANIZE_HISTORY` | `0` disables native grouping and archiving on new ACP conversations. Takes precedence over `telepathy config organize-history on`. Configure the separate retention check with `telepathy config cleanup-days off`. See [Session history](history.md) |
| `TELEPATHY_CHANNEL_LAND_MS` | How long an idle CodeBuddy Code session may take to show a channel message before its hooks take over. Default 10 seconds ([CodeBuddy Code](agents/codebuddy.md)) |
| `TELEPATHY_WEB_AUTOSTART` | Set to `0` to opt a process out of automatic [dashboard](console.md#when-the-dashboard-runs) startup. `telepathy web` still opens it on demand. |
| `TELEPATHY_WEB_IDLE_MS` | How long the dashboard stays up without requests once no Telepathy process remains. Default 30 minutes. |
| `TELEPATHY_OPTIONS_TIMEOUT_MS` | Time allowed for each ACP adapter to return its model choices. Default 8 seconds |
| `TELEPATHY_NAME` | A stable name for the session ([A stable name](sessions.md#a-stable-name)) |
| `TELEPATHY_AUTO_UPDATE=0` | Turns auto-update off, whatever `telepathy config` says ([Auto-update](telepathy-command.md#auto-update)) |
| `TELEPATHY_BRIDGE_PORT` | The bridge's port, 47380 by default, the same on every device ([Devices](devices.md)) |
| `TELEPATHY_BRIDGE_REVIVE` | `0` stops telepathy from starting this device's bridge again after it crashed ([Devices](devices.md)) |
| `TELEPATHY_BRIDGE_RESTART_WAIT_MS` | How long the bridge waits for your other devices before it restarts into an update. Default 10 minutes ([Devices](devices.md)) |
| `TELEPATHY_REVIEW_TIMEOUT_MS` | How long a subagent's permission reviewer has to answer before the request goes to the parent. Default 90 seconds ([Fewer permission requests](subagents.md#fewer-permission-requests)) |
| `TELEPATHY_AGENT_REST_MS` | How long a subagent has nothing to do before its harness process closes until the next message. Default 600000 (10 minutes), `off` keeps it running ([Subagents](subagents.md)) |
| `TELEPATHY_DISABLED=1` | telepathy's hooks, MCP server and plugins do nothing in that process. telepathy sets it for the permission reviewer it starts ([Fewer permission requests](subagents.md#fewer-permission-requests)) |
| `TELEPATHY_GATEKEEPER_PROBE_MS` | How long `setup` and `update` wait for `--version` from a program that still has an unapproved quarantine flag before they treat it as held by macOS. Default 15 seconds ([Setup](telepathy-command.md#setup)) |
| `TELEPATHY_GROKBOT_DEBOUNCE_MS` | How long a connected Grok Bot's host waits for more messages to share one run. Default 400, at most 1.5 seconds after the first ([A routine webhook](agents/grok.md#a-routine-webhook-telepathy-grokbot)) |
| `ANTIGRAVITY_AGENTAPI_EXE` | When it points at `language_server`, the Antigravity App sidecar runs `<exe> agentapi send-message` ([Antigravity](agents/antigravity.md#the-app-sidecar)) |

## Troubleshooting

- **A session isn't listed:** it needs telepathy installed in that agent, and a restart if it was already open. With
  `TELEPATHY_DEBUG=1`, the debug log shows whether its hooks and server started.
- **Messages arrive late:** that agent can't be woken while idle (see [Supported agents](agents/README.md#supported-agents)); it sees
  messages at its next turn.
- **An update says macOS is most likely holding a program:** that agent's CLI still has the quarantine flag it was
  downloaded with and didn't answer `--version`, so it is waiting for an approval on that Mac's screen. Run it once in
  Terminal on that Mac and click Open if macOS asks, or clear the flag with the `xattr -d com.apple.quarantine <file>`
  command the message gives, then run `telepathy update` again (see [Setup](telepathy-command.md#setup)).

A few best-effort lookups use files that aren't documented interfaces; if the files change, telepathy falls back
gracefully: display names come from Claude's and Codex's session files, falling back to the folder name; a Codex
row's busy/idle status comes from the end of its thread log; whether Codex approved telepathy's hooks comes from the
`[hooks.state."telepathy@…"]` table names in Codex's `config.toml` (only those names are used); `codex queue` and `thread/queue/delete` are marked
experimental in Codex's app-server protocol; what the user typed or stopped in a WorkBuddy task comes from the app's `user-display` folder and `daemon.log`; and plugin monitors are an experimental Claude Code plugin component.

## A webhook wake

`~/.telepathy/delivery.json` (mode 600, or it is ignored) can name a peer and a `webhook` URL, or a `command` argv.
Set `key` and telepathy sends `Authorization: Bearer <key>` and `X-Automation-Key: <key>`. `authHeaders` replaces
those names. `headers` overrides one of them. Messages for the same URL wait 400ms after the last one (at most 1.5s
after the first, or `TELEPATHY_WAKE_DEBOUNCE_MS`) and go out as one POST, `{"id","ids","from","count","at"}`, with an
8 second timeout and no retry. `count` is how many of those messages are still in the inbox. The body has no message
text. The receiver must treat it as untrusted and read the inbox. The message is not removed. A failed POST is
appended to `~/.telepathy/wake.log` with the time, the host, and the status or error. The key and the message text are
not written there. `node <installed-copy>/dist/delivery.mjs test` posts `{"event":"probe"}` and prints the HTTP
status, so the URL can be checked without a real message. Receivers ignore probe events.

## This doorbell does not carry the message

The remote routine cannot read this machine's inbox, so something on this machine still has to: a persistent local
client, or the telepathy server kept on a stable name with `TELEPATHY_NAME` or `--name`. For a Grok Bot routine,
`telepathy grokbot` sends the message itself (see [A routine webhook](agents/grok.md#a-routine-webhook-telepathy-grokbot)).
