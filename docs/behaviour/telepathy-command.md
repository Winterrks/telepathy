# The telepathy command

`telepathy` is a separate program from the plugin. It is published as **telepathy-cli** (the npm name `telepathy` is already taken). The plugin in this repository stays the private package OpenCode installs from git, still version 0.18.0. Requires Node 20 or newer.

Install it and set up every agent CLI it finds:

```sh
npm install -g telepathy-cli && telepathy setup
```

```sh
telepathy setup [--dry-run]           # install, update, approve hooks and install ACP adapters, everywhere
telepathy update [--dry-run] [--force] # every installed copy, each with that harness's own updater
telepathy status                      # what is installed, and whether GitHub is newer
telepathy doctor                      # status, plus Node and which harness CLIs are on PATH
telepathy install [--dry-run] [--only claude,codex]
telepathy config auto-update off      # on by default; TELEPATHY_AUTO_UPDATE=0 also disables it
telepathy run <agent> [args...]       # the agent in its ACP mode, under telepathy's host
telepathy run --tui <agent> [args...] # the vendor TUI itself
telepathy run --list
telepathy run --headless --name box <agent>
telepathy web                         # Open the automatically started dashboard in a browser
telepathy web --stop                  # Pause dashboard startup until you open it again
telepathy web codex:api               # Open one transcript and send messages
telepathy agents                      # List the same sessions in the terminal
telepathy history organize            # Preview native history changes
telepathy cleanup                     # Preview inactive records, 30 days by default
telepathy config cleanup-days off     # Disable the daily retention check
telepathy list-options                # Discover ACP models here and on allowed devices
telepathy ps
telepathy stop box
telepathy bridge start                # reach sessions on your other devices (see Across devices)
telepathy grokbot connect <name> <url> # a Grok Bot routine webhook as a session (see Grok Bot)
```

See [Session dashboard and CLI](console.md) for all the session commands, including `start-agent`, `send`,
`transcript`, `set-model`, `answer-permission` and `set-permission-mode`.

[Session history](history.md) covers native grouping, local log compression and restoring a saved record.

## Setup

`telepathy setup` looks for every agent CLI on `PATH`. It installs telepathy where it is missing, updates a copy older
than GitHub, approves telepathy's own Codex hooks, installs the Claude Code and Codex ACP adapters
(`@agentclientprotocol/claude-agent-acp`, `@agentclientprotocol/codex-acp`) when they are missing, updates them, replaces Zed's retired `@zed-industries` packages of the same names (`update` does too), and enables the Antigravity
App sidecar. It prints one line per agent and then what is left for you: Cursor installs from the Marketplace tab of
`/plugin`; Grok and Cursor load Claude Code's copy; Hermes, OpenClaw and Pi have no plugin. `--only claude,codex`
limits it, `--no-hooks` and `--no-adapters` skip those steps, and `--dry-run` only prints the plan. It exits 1 when
something failed.

On macOS, an agent CLI can still have the `com.apple.quarantine` flag it was downloaded with (Homebrew casks such as
`claude-code` and `codex` arrive with it), and macOS may hold it at launch until someone approves it on the Mac's
screen. Started from the background or over SSH, a held program waits until the step times out. Before `setup`,
`update` and auto-update run a program whose flag nobody approved, they run `<program> --version`; when that hasn't
answered within 15 seconds (`TELEPATHY_GATEKEEPER_PROBE_MS`), the step is skipped. The agent's line says why, with
the two ways out (run it once in Terminal on that Mac and click Open if macOS asks, or
`xattr -d com.apple.quarantine <file>`), and the summary lists it as not updated until macOS approves it. A
quarantined program that answers runs as usual, and one whose flag has the user-approved bit, which clicking Open
sets, is not checked. `telepathy doctor` marks a held program `held by macOS` and skips the Codex hook check while
`codex` is held.

## Running an agent under telepathy's host

`telepathy run <agent>` starts the agent in its ACP mode under telepathy's host, so an incoming message starts a turn even while the session is idle: `claude-agent-acp` (Claude Code; `claude-code-acp` is the older adapter name), `codex-acp` (Codex), `opencode acp`, `kilo acp`, `copilot --acp`, `qwen --acp`, `grok agent stdio`, `devin acp`, `cursor-agent acp`, `kimi acp`, and `agy acp` (alias `agy`; falls back to `antigravity acp`, `antigravity-acp`, or `agy_acp_server.par`). Claude Code and Codex need their adapters: `npm install -g @agentclientprotocol/claude-agent-acp` and `npm install -g @agentclientprotocol/codex-acp`. The Codex adapter runs Codex's own app-server; Zed's earlier one bundled an older Codex that could refuse settings in `~/.codex/config.toml`. When one is missing, `run` says so and exits. `telepathy run --tui <agent>` execs the vendor CLI with your arguments and a full terminal instead. A session started that way, or started on its own without `telepathy run`, keeps its own TUI and is reachable through its plugin as before. Hermes, OpenClaw and Pi have no ACP mode and start their CLI. Telepathy is installed first if it is missing. A newer GitHub version is checked from the local cache and updated in the background, without blocking the session. The ACP host has telepathy's tools when the agent's own plugin starts telepathy's MCP server, or when the agent accepts one from the host; otherwise it says the session has no telepathy tools, and the session can still receive.

## Hosted and headless sessions

`telepathy run --headless <agent> --name <name> [--cwd <dir>]` keeps a peer up until `telepathy stop`. Claude Code stays on `claude -p` with stream-json stdin. Codex is an app-server thread. OpenCode (and Kilo) is `serve` plus a session prompt. Antigravity is a long-lived `agy --input-format stream-json --output-format stream-json` (not `agy -p`), and it refuses to start on a consumer login. Copilot and Qwen use the ACP host. The terminal shows a short status line. The harness's raw stream is appended to a log under the telepathy state directory. Model text is written as normal output, not one line per chunk. `--name` is the only peer: when the agent already has the telepathy plugin, that plugin's server is given `TELEPATHY_NAME` and the host does not register a second peer. A send succeeds only when the transcript shows the message id, inside the same 110 second confirm. An ACP turn that starts with a tool call or a permission request counts as delivered. An exited peer fails immediately and leaves nothing in the inbox. A failed send withdraws its copy, including a stream-json line or ACP prompt that has not been submitted. Ctrl-C during an interactive ACP turn cancels that turn; Ctrl-C while idle, or a second Ctrl-C, exits. `/exit` and `/quit` exit immediately, including while a turn or a permission question is open, and are not sent to the agent. Matching ignores case and surrounding whitespace.

## Auto-update

Auto-update normally checks once a day in a background process. A session-start hook, the MCP server
or the bridge can start the check. When a trusted bridge advertises a newer version, the local bridge
can check sooner, up to once an hour for that version. Each device uses its own package sources.
While Codex's copy waits for open sessions ([Codex](agents/codex.md#update)), the check runs every hour.
`TELEPATHY_AUTO_UPDATE=0` overrides the config setting. Check `~/.telepathy/auto-update.log` for results.

## Updating every agent

Run `telepathy update` to update the global npm CLI and every detected Telepathy plugin on this
device. Use `telepathy update --dry-run` to preview the plan. A missing plugin needs `telepathy setup`.
Any installed plugin's bundled updater also works.

```sh
node ~/.claude/plugins/cache/telepathy/telepathy/<version>/dist/update-all.mjs
```

Manual and automatic updates share a lock. A separate `TELEPATHY_HOME` limits updates to installations
in that profile. The updater leaves npm links to source checkouts alone. It stages the global CLI under
a temporary npm prefix, checks the executable's version before and after the switch, and restores the
previous package if validation fails. A plugin failure still allows the other plugins and CLI to update.

Each harness uses its own update command. The updater checks the resulting files and versions and keeps
a backup of managed plugin folders during replacement. Versioned plugin paths removed by an installer
are restored for open sessions. OpenCode 2 installs its new timestamped package alongside older copies.
OpenCode 1 and Kilo prepare a replacement in a separate cache. Kimi uses its managed installation.
Grok and Cursor can import Claude Code's copy. Independent installations are checked separately.
If Cursor only refreshes its marketplace index, finish the plugin update in Cursor's `/plugin` tab.

`telepathy update`, `telepathy setup` and auto-update also keep the Claude Code and Codex ACP adapters at npm's latest
version, when they are global npm packages. The adapter's version decides which models an agent started by telepathy can
use, and which one `opus` is. A new version is installed in a folder of its own and has to answer ACP's `initialize`
before it takes the old one's place. Agents that are running keep the version they started with; one that is stopped and
resumed gets the new one. An adapter is about 400 MB on disk with the agent it carries.

A failed verification is reported. Recovery covers managed package files. External marketplace state,
manually maintained folders and changes made independently by a harness may require attention.
Only previously approved Codex hooks are approved again. The updater checks the device ID, dashboard
link and running hosted session records after updating. It reports a stopped or changed host without
restarting it or overwriting its identity. Open sessions keep the code they loaded until they restart.
