# Session history

Telepathy keeps live ACP sessions in [the dashboard](console.md). Each harness also owns a saved
conversation. Telepathy uses that conversation's ID with `session/load` when a parent resumes a stopped
agent. It never has to replay a Markdown transcript as a fresh prompt.

## Where sessions appear

New ACP conversations use the installed harness's own history controls where available.

| Harness | What Telepathy does | What remains visible |
|---|---|---|
| Codex | Moves a new ungrouped root thread into the **Telepathy** sidebar section when it starts producing output. | The section and the thread are still accessible in clients that support sections. Collapsing the section keeps the sidebar compact. |
| Claude Code | Uses the adapter's Claude Agent SDK to set the native archive mark after a turn. A later prompt can clear it, so Telepathy checks again after the next turn. | Clients that include archived sessions can still show the conversation. |
| OpenCode | Uses the local v2 `session.update` operation to archive the exact session. | The session remains available to the running host and through archived history. |
| Other harnesses | Leaves the application's history alone. | The app controls its own session list. |

Telepathy preserves the existing login, settings and plugin directories. It doesn't copy credentials or edit
the applications' databases. Native history features depend on the adapter and CLI versions. If a capability
is unavailable, the agent can still work. A terminal session loaded from your previous history stays in its
existing location. Existing Codex sections that you selected yourself take priority.

`telepathy config organize-history off` disables organization on launch. Use `on` to enable it again.
The 30-day cleanup check has its own setting below.

## What transcript.md contains

For a detached agent the file is `~/.telepathy/agents/<harness>-<name>/transcript.md`. A direct ACP
terminal run keeps its file under `~/.telepathy/acp-runs/<id>/`. `TELEPATHY_HOME` changes this root.
When a new agent takes an old address, the previous saved record moves to `retired-agents/<id>/`.
The address then identifies the new agent.

The Markdown includes prompts and messages observed by the host, visible replies, tool titles or IDs,
tool status updates and turn endings. A detached agent also records who started it, the working folder,
permission requests and decisions, delivery issues and stop or resume events. A command or a short input
can appear in a tool title or a permission request. Treat transcripts as private.

The host skips private thought chunks and the full raw tool payloads and outputs. A tool result quoted
in the agent's reply remains part of that reply. The dashboard's **Show raw transcript** button shows
the host's Markdown. It doesn't expose the entire native log.

Native storage varies. Codex stores rollout events and [archives](https://developers.openai.com/codex/app-server/).
[Claude Code](https://code.claude.com/docs/en/how-claude-code-works) keeps JSONL transcripts under its projects
directory. [OpenCode](https://opencode.ai/docs/cli/providers/) uses a database that also holds saved
accounts. A single ACP transcript format lets the browser show the same conversation view for all
harnesses and include Telepathy-specific delivery and permission events. Telepathy separately checks native
history where needed to confirm that a message reached its destination.

Model discovery uses an active session's advertised choices or `session/options` when available. An
adapter without those capabilities may need a brief `session/new`. Claude reviewers and fallback Claude
probes ask the adapter to disable persistence.

## Preview and restore

Run these commands on the machine that hosts the agent.

```sh
telepathy history organize
telepathy cleanup --days 30
telepathy cleanup --harness codex --json
```

`history organize` previews native organization for earlier, stopped sessions regardless of age.
`cleanup` checks inactivity as well. The commands print a preview by default. Review the list before
adding `--apply`. To limit an action to one record, use an exact address, ref or the history ID shown in
brackets. Use the ID when an address has been reused.

```sh
telepathy history organize codex:review --apply
telepathy cleanup codex:review --days 30 --apply
telepathy history restore codex:review --apply
```

A cleanup archives eligible native sessions through supported app operations. It also compresses
`transcript.md` and `host.log` to gzip if they are at least 1 KiB and compression saves space. A harness
without a supported archive operation can still have its local logs compressed. Telepathy keeps the
session ID, task, settings and recovery record. It doesn't remove repositories, worktrees, credentials
or native conversations.

A local parent resuming an archived agent restores its logs and any archive mark set by cleanup before
asking the harness to load the original session. `history restore` performs that restoration without
starting a turn. It doesn't undo a section assignment or an archive mark that existed before cleanup.
The harness may have a separate retention policy. Its native conversation and working folder still
need to exist for a resume.

## Automatic check

Starting an ACP agent or direct ACP terminal run checks for old records at most once per day on that
device. The default is 30 days. Only records explicitly marked as created by the updated host participate.
For older records, use the manual preview. No separate background service is required.

```sh
telepathy config cleanup-days 30
telepathy config cleanup-days off
```

A stopped or failed host must have no live process, pending resume, open task or retained worktree.
Telepathy checks the host files and, where supported, the native session's last activity. It skips records
that it can't safely identify. Codex archive can close a running thread and include descendants, so the
check also skips loaded Codex threads and those that may have descendants. A session that only shares an
agent's title or folder is never enough to identify a cleanup target.
