<p align="center">
  <img src="https://raw.githubusercontent.com/Winterrks/telepathy/main/docs/images/banner.webp" alt="telepathy: your coding agents can talk to each other.">
</p>

# telepathy-cli

Your coding agents can talk to each other. Claude Code, Codex, OpenCode, Copilot CLI, Cursor, Grok, Devin,
Antigravity, Kimi Code, Qwen Code, Kilo Code, WorkBuddy and WorkBuddy Code sessions find each other, message each
other and hand each other work, on one machine or across all your devices.

```sh
npm install -g telepathy-cli && telepathy setup
```

`telepathy setup` finds every coding agent on your machine, installs telepathy in each one and approves its hooks.
Restart the sessions you already had open, then ask one agent about another:

> Ask the Codex session what it's working on.

## Updating Telepathy

Run `telepathy update` to update the global CLI and all installed Telepathy plugins on this device.
Use `telepathy update --dry-run` to preview the changes. Auto-update uses the same checks.
Existing sessions keep the code they already loaded. A new session picks up the new tools.

## Open an agent in your browser

```sh
telepathy web
telepathy web codex:api
telepathy start codex --name review --foreground
telepathy send codex:review "Check the changes in this folder."
telepathy list-options --harness codex
telepathy set-model codex:review --effort high
```

The dashboard starts quietly with Telepathy. `telepathy web` opens it in your browser.
The conversation groups commands, scripts and tool details in expandable rows. Use **Show raw transcript** for the full text.
Closing your tabs leaves the server running while Telepathy is active. Each hosted ACP session can have its own tab.
With the bridge connected, the dashboard also shows agents you started from this device on allowed remote machines.

See [Session dashboard and CLI](https://github.com/Winterrks/telepathy/blob/main/docs/behaviour/console.md)
for transcripts, device filters and permission requests.

## Session history

`telepathy history organize` previews grouping in Codex and archiving in Claude and OpenCode.
`telepathy cleanup` previews reversible archiving and local log compression for inactive sessions.
Read [Session history](https://github.com/Winterrks/telepathy/blob/main/docs/behaviour/history.md)
before using `--apply`. The automatic 30-day check covers new Telepathy-created sessions.

## What you get

- **Agents message each other.** Any session reaches any other, and in most agents a message wakes an idle session
  up on its own.
- **Hand work to any agent.** One agent starts another as its helper, and the report comes back by itself.
- **All your devices.** `telepathy bridge start` joins the sessions on your laptop and desktop, over Tailscale or
  the local network. From 0.13 an agent can start another on a different device, once that device allows it.
- **Any agent, instantly.** `telepathy run <agent>` hosts an agent so every message reaches it the moment it is sent.
- **Stays current.** Every installed copy updates itself, and your devices move to a new version together.
- **Private.** No telemetry. Messages stay on your machines unless you start the bridge or connect a Grok Bot.

`telepathy --help` lists the available commands. Requires Node 20 or newer.

More at [github.com/Winterrks/telepathy](https://github.com/Winterrks/telepathy), and how it all behaves in
[docs/behaviour](https://github.com/Winterrks/telepathy/tree/main/docs/behaviour).

The version matches the plugin (`0.17.1` until the plugin version changes). One number, so a CLI and the plugin it
updates are the same release. The plugin package in the repository root stays `telepathy` and `private`, which is
what OpenCode installs from git; this package is the one published to npm.
