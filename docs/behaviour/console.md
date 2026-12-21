# Session dashboard and CLI

Telepathy starts a local dashboard server automatically and keeps the browser closed.
Run `telepathy web` to open the dashboard in your default browser. Choose a session to see its transcript
and send a message. The arrow at the right of a row opens it in a separate tab. Use the sidebar to switch
sessions, the title to see the folder and parent, and the plus menu to download the transcript or copy a
command to reopen the session. Dark mode is the default. The sun or moon at the bottom of the sidebar
switches appearance.

```sh
telepathy agents
telepathy web codex:review
telepathy send codex:review "What are you working on now?"
telepathy transcript codex:review --follow
```

Use the full address, an unambiguous name, or the ref from `telepathy agents`. A device suffix such as
`codex:api@laptop` selects the other machine. Use `--device local` on `agents` for this device alone. The
`--json` flag gives scripts the session records. To send a multiline message from stdin, use
`telepathy send codex:api -`. In the browser, Enter sends and Shift+Enter adds a line.

## Which sessions appear

The dashboard lists live [subagents](subagents.md), `telepathy start-agent` sessions, and `telepathy run`
sessions using ACP, including `run --headless --acp`. A standalone vendor app, `run --tui`, a non-ACP
headless session or a temporary discovery or permission reviewer session stays out of the list.

The conversation groups tool calls under expandable rows. A command that spans several lines stays
together, including on an existing agent. **Earlier activity** holds the beginning of a page when it
starts partway through a section. Load the previous page to join the two parts. Raw view and downloads
preserve the recorded text.

The host keeps the transcript and owns the connection to the harness. A browser tab follows that launch,
even if another agent later uses the same name. The latest 64 KiB appear first. Use **Load earlier messages**
to read farther back or choose **Show raw transcript** for the host's Markdown. Reading a transcript
doesn't consume the session's inbox. See [Session history](history.md) for what the transcript contains,
how native archive operations work, and the 30-day cleanup policy.

A message goes directly to the host. A busy Codex with steering support can take it during its turn. For
other busy adapters it waits for the next turn. A pending message is held by the running process and can be
lost if it stops. An older `start_agent` host can still show its transcript and receive messages through the
confirmed peer inbox. The harness sees those as peer messages. Live configuration needs a new host.

## Start a session for yourself

```sh
telepathy start-agent codex --name review --foreground
telepathy start-agent opencode --name api "Review the API changes."
telepathy stop-agent opencode:api
```

`start` is a short name for `start-agent`. Add `--cwd DIR`, `--worktree`, `--model ID`, `--effort LEVEL` or
`--device NAME` as needed. Use `--foreground` to open the conversation immediately. Without a prompt, the
session waits for your first message. A CLI-started agent runs independently of the shell. Closing a tab
leaves it running.

Agents started by a parent session keep their usual lifetime. The parent still receives reports and
permission requests. Ask it to use `start_agent` with `foreground: true` to open the conversation directly.

For your own CLI-started agents, check the permission request in the transcript first. Answer with
`telepathy answer-permission <agent> <request-id> allow` or replace `allow` with `deny`. Add `--always`
only to remember the eligible command prefixes shown by the request. Set `--mode auto` or `--mode ask`
at startup or use `telepathy set-permission-mode <agent> --mode ask`. Repeat `--allow PREFIX` to set
the list or use `--clear-allow` to clear it. These flags follow the [subagent policy](subagents.md#fewer-permission-requests).

## See models and change settings

```sh
telepathy list-options
telepathy list-options --harness codex --device local --json
telepathy list-options --environment laptop
telepathy set-model codex:review --model MODEL_ID --effort high
telepathy set-model codex:review --effort medium
```

Use a model ID and effort level from the listing. Available choices depend on the adapter, account and
current model. Telepathy uses a live offer when available. Otherwise it asks for `session/options` when
the adapter supports it, or briefly opens an ACP session without a prompt or an interactive sign-in. Some adapters may record an empty session.
Discovery reports missing launchers and sign-in failures separately. The JSON form includes unavailable
harnesses. A running session's own selectors are the most specific source.

Browser controls show the choices the active adapter advertises. Changes during a turn apply between turns.
The transcript records the outcome. A model change can replace the effort choices. If the second change
fails, the accepted model may already be active.

## Devices and local access

Use **All devices** to see local sessions alongside remote agents you started from this device. Select
a device to narrow the list. For example, run `telepathy web codex:review@laptop` to open a remote
session directly. The [bridge](devices.md) must be running on both machines, and the laptop must allow
this device to start agents. Sessions started independently on the laptop stay private. Update older
bridges on both devices for these commands.

Use `telepathy web --no-open` or `telepathy web <agent> --no-open` to print a private local URL. Keep that
URL out of shared messages and logs. `webui` and `open` also work in place of `web`.

## When the dashboard runs

The bridge, plugin servers, long-running monitors, sidecars and hosted agents share one server per
`TELEPATHY_HOME`. Startup opens no browser tabs. Run `telepathy status` to see whether it is running.
`telepathy web` opens the existing server or starts one on demand if you have no session open.

When you run `telepathy web` after an upgrade, the new dashboard can take over the previous local
address and private link. Refresh an existing tab to load the updated interface. The background check
leaves an existing dashboard alone.

Closing every browser tab leaves the server running as long as a Telepathy process is alive. If the
server exits unexpectedly, a running host checks for it every 30 seconds and starts it again. Reopen
the dashboard with `telepathy web` to get the new private URL after a restart.

After the last host exits, the server can shut down after 30 minutes of inactivity. Visible tabs refresh
automatically. A background tab sends a keepalive every five minutes while the browser allows it to run.

`telepathy web --stop` explicitly pauses automatic startup and leaves the agents and bridge running.
Open the dashboard again with `telepathy web`, a direct session link from the CLI, or a foreground launch
to resume automatic startup. [Privacy and security](privacy-and-security.md) covers local access and storage.
