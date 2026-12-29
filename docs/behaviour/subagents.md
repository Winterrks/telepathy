# Subagents

`start_agent` starts another coding agent as a subagent of the session that calls it, the way Claude Code's own Agent
tool does, but across harnesses: a Claude session can start a Codex, a Codex can start an OpenCode, and so on.

```
start_agent(harness: "codex", description: "Review auth changes", prompt: "Review the diff on this branch…",
            model: "gpt-5.5", effort: "high", isolation: "worktree")
→ Started codex:review-auth-changes [codex-h-review-auth-changes], Codex in …/worktrees/codex-review-auth-changes,
  with mode auto, model gpt-5.5, effort high.
  Transcript: ~/.telepathy/agents/codex-review-auth-changes/transcript.md
```

Use `list_options` to discover installed harnesses and model IDs before starting a session. The filters are
`harness` and `device` (also called `environment`). Without filters, the tool checks this machine and all
trusted devices, reporting any offline or unavailable devices individually. The result includes a
`structuredContent.devices` array. Discovery prefers a live session, unless its harness was updated after it started, or `session/options` and may open a
short session without prompting it when the adapter lacks that method. A model ID with no version in it comes with
the harness's name for it: Claude Code's `opus` is listed as `opus (Opus 5.6)`. `start_agent` and `set_model` take
either, and their results name both.

```
list_options(harness: "codex", device: "local")
start_agent(harness: "codex", description: "Interactive review", foreground: true)
set_model(agent: "codex:interactive-review", effort: "high")
```

`foreground: true` opens the [session dashboard](console.md) directly on this agent on the parent's device.
Omit `prompt` in this mode if the person wants to write the first message. The parent still controls
permissions and receives the agent's reports. A start result includes the `telepathy web` command for that
agent. In Claude Code the task carries it in the immediate response.

`set_model` accepts a model, effort or both. Only the agent's parent can use this tool. With
every harness a change counts from the agent's next turn. An idle agent is changed at once. A busy one keeps its old
settings until the running turn ends, also for a message that joins that turn; the result says so and names the
settings it is still using, and the outcome goes to the transcript.
A model can change the effort choices. If the harness accepts the model but refuses the effort, check the
current settings in the error. A model change leaves the permission mode alone.

- **What runs:** the harness in its ACP mode under a small detached host (`agent.mjs`), with telepathy's tools when
  that harness has the plugin. It is a session like any other: it shows in `list_peers` and `telepathy ps`, and anyone
  can message it.
- **Results:** the call returns at once. Each time the agent's turn ends, its final message (the last stretch of text
  after its last tool call) arrives at the parent as a `<telepathy-peer-message kind="agent-result" transcript="…">`,
  under the same delivery confirm as any message. Continue it with `send_message`; its next turn reports back the same way.
  A message to a Codex agent in the middle of a turn goes into that turn (codex-acp's `_session/steering`), so a long
  turn doesn't outlast the sender's wait. It counts once Codex's own log has it; if Codex drops it because the turn
  ended first, it goes as the next prompt. A Claude, Copilot, Cursor or Grok agent gets it from telepathy's hook after
  its next tool call (for Claude, its file, shell and MCP tools), unless its own telepathy server is posting it into
  Claude's inbox socket; it counts once that session's transcript shows it. Otherwise it arrives when the running turn
  ends.
  Messages from its parent tell the subagent not to reply with `send_message`; if it still calls `send_message` to its
  parent during a turn, that text is held and included in the turn's final report instead of sent twice.
- **A turn that failed:** when the harness could not finish the turn (no network, out of usage, a provider's error),
  its own words take the report's place, unchanged: `Internal error: getaddrinfo ENOTFOUND opencode.ai`, or `You've hit
  your usage limit…`. A background task ends as `failed` with them; a message starts with `This agent's turn failed.`
  and then quotes them. That includes a harness that ends such a turn normally: Codex's failures, Antigravity's `⚠ …`
  notices and Cursor's "Upgrade your plan to continue". telepathy doesn't start the agent again on its own. It keeps
  its conversation, and a `send_message` goes on from there.
- **Transcript.** `~/.telepathy/agents/<harness>-<name>/transcript.md` contains the task, messages observed by the
  host, agent text, tool names and statuses, permissions and delivery notes. The native session ID is what the
  harness loads on resume. See [Session history](history.md) for storage, archiving and retention.
- **Mode, model, effort:** set over ACP from what the harness offers on `session/new`. The agent runs in auto mode:
  its harness's own (`auto`, Copilot's `autopilot`, Devin's `smart`, Codex's `agent` ("Auto review"); never a bypass or yolo mode), or telepathy's
  for a harness with none over ACP (Cursor, OpenCode, Kilo; see [Fewer permission requests](#fewer-permission-requests)). `model` matches an id or a
  unique part of one (`opus`, `gpt-5.5`); `effort` is the harness's own name for it. A model that does not exist is an
  error that lists what is there; an effort the harness has no setting for is noted.
- **Permissions:** a request the harness's auto mode still makes, or one telepathy's reviewer leaves to the parent,
  goes to the parent as a `kind="permission"` message. The parent asks its user and calls `answer_permission`. No
  answer within 10 minutes is a denial. To be asked less, see [Fewer permission requests](#fewer-permission-requests).
  Listings show it as waiting on a permission prompt only while such a request is with the parent; a check its
  harness's auto mode makes on its own (Codex's automatic review fires its permission hook too) is not one.
- **Isolation:** `isolation: "worktree"` gives it a git worktree and a `telepathy/<name>` branch under
  `~/.telepathy/worktrees`. At stop, an unchanged worktree is removed with its branch; a changed one is kept.
- **Lifetime:** until `stop_agent`, or until the session that started it ends: within 15 seconds for a Claude Code
  session, like its own subagents, and 10 minutes for other agents. A restart of the session's MCP server (a plugin
  reload) is not the session ending, and neither is a moment the session is missing from telepathy's registry while
  Claude Code's own process still runs. When the harness exits on its own (a crash, a sign-out), the parent gets a
  report saying so.
- **Resting:** an agent with nothing to do for 10 minutes closes its harness process, which for a Codex with its MCP
  servers is often 500 MB or more. Its small host stays, so the agent is listed, idle and reachable as before. The next
  message from any session, a model change or a prompt in the [dashboard](console.md) starts the harness again and loads
  the saved conversation (ACP `session/load`) with the same mode, model and effort, before the message goes in. The
  transcript notes both. What lives only in the harness's own process does not come back, such as variables in a
  JavaScript REPL. An agent keeps its harness while a command it started is still running, after it used a tool whose work goes on
  inside the harness (Claude's timers, monitors, own subagents and workflows), and when its harness can't load a saved
  session. If it can't be started again, the send fails, the parent gets a report, and the agent is stopped like any
  other. `TELEPATHY_AGENT_REST_MS` changes the time, and `off` turns it off.
- **Resuming:** a `send_message` to an agent this session started that has stopped, for any of those reasons,
  resumes it. Its host starts again on the same folder, worktree and settings, loads the harness's saved
  conversation (ACP `session/load`), and delivers the message; the original task is not sent again. The reply says it
  was resumed and why it had stopped. A harness that can't load the conversation, or a folder that is gone, fails the
  send with that reason and the transcript, rather than going on in a session that remembers nothing. Claude's
  built-in `SendMessage` to a stopped agent is pointed to telepathy's `send_message`. An agent on another device is
  not resumed yet: a send to it says it is gone.
- **Harnesses:** every one with an ACP mode (see `telepathy run --list`). Claude Code and Codex need their ACP adapters.
  A harness that needs a sign-in it cannot do itself (`kimi login`, `grok login`) fails to start with that reason.

## Fewer permission requests

A harness with no auto mode over ACP asks about every command. Cursor's ACP server reads only `--force` (run
everything) and treats its Auto-review setting as Allowlist, so a Cursor agent asks about each shell command
that is not on Cursor's own allowlist. telepathy's auto mode stands in for the missing one, and is on by default.
Three things decide what still reaches the parent, each per agent:

- **`always`:** `answer_permission(..., allow: true, always: true)`, or "Don't ask again" in the Claude Code
  dialog, allows that request's commands from now on. The request names them: `git status` for `git status -s`,
  `gh run list` for `gh run list --repo …`, `ls` for `ls -la`. A command that runs other code (`node x.js`,
  `bash -c …`, `FOO=1 npm test`) or that can't be split safely (`$(…)`, a redirect to a file, a heredoc) names
  none.
- **An allow list:** `permissions: { allow: ["git status", "npm test", "ls"] }` on `start_agent`, or
  `set_permission_mode(agent, allow: [...])` while it runs, which replaces the list. An entry is a command prefix in
  whole words (`Bash(git status:*)` and `Shell(git)` are read the same way), or `Edit`, `Read`, `Search` or `Fetch`
  for every request of that kind. A command goes ahead only when each part of it (split at `&&`, `||`, `;`, `|`) is
  allowed. `cd <dir>` and `git -C <dir>` need no entry. `$(…)`, backticks, `>` to a file and `&` never match.
- **telepathy's auto mode:** for a harness with no auto mode of its own, on unless `start_agent` has
  `permissions: { mode: "ask" }` or `set_permission_mode(agent, mode: "ask")` turns it off. A second session of the
  same harness, started in the background on the agent's first request, judges each request the allow list doesn't
  cover. It answers ALLOW for routine work inside the agent's folder (reading, git status and commits, building,
  testing, pushing its own branch) and ASK for anything else (pushes to main, force pushes, secrets, posting
  anywhere, system settings, sudo, other machines). ASK, no clear answer, a failure, or no answer within 90 seconds
  (`TELEPATHY_REVIEW_TIMEOUT_MS`) sends the request to the parent as before, with the reviewer's reason. The
  reviewer never denies, and nothing approves everything. A harness with an auto mode of its own runs in it
  whatever `mode` says, and what it still asks about goes to the parent unreviewed.

The reviewer runs in a read-only mode (Cursor's `ask`, others' `plan`), on the harness's cheapest model by name
(`nano`, then `lite`, then `mini`, `haiku` or `flash`) at medium effort, or on the `model` in `permissions`.
It runs without telepathy: no MCP server, and `TELEPATHY_DISABLED=1` keeps the harness's own telepathy plugin out,
so it is no session anyone can message. Each permission request it makes is refused. It starts again after 20
reviews, so their context stays small, and is tried again 5 minutes after it fails to start. The agent's transcript
records each request as allowed by the list, allowed by the reviewer, or asked.

## In Claude Code: a background task

In Claude Code's terminal, `start_agent` answers with an [MCP task](https://code.claude.com/docs/en/mcp) instead of a
result, so the agent is a background task of Claude Code's own, with no model standing in between:

```
start_agent(harness: "opencode", description: "Build bridge API", prompt: "Add the /v1/devices endpoint…")
  ⎿ started server-side task opencode:build-bridge-api            (the footer counts it: 1 MCP task)
⏺ MCP task opencode:build-bridge-api (plugin:telepathy:bridge/start_agent) completed.
```

- **The report** is the task's result: Claude gets it when the agent's turn ends, and starts on it if it was idle. A
  turn that failed settles the task as `failed`, with the harness's own words.
- **Follow-ups:** `send_message` to an idle agent returns a task the same way (`opencode:build-bridge-api#2`), whose
  result is its next report. A `send_message` while a task already follows the running turn steers that turn without
  opening a second competing task. A `send_message` that resumes a stopped agent returns a task too. Calling Claude's built-in `SendMessage` on an agent started with `start_agent` is
  stopped with a pointer to telepathy's `send_message` so follow-ups run as background tasks.
- **Stopping:** `TaskStop`, or `x` in `/tasks`, cancels the task, and that stops the agent. Ending the session stops
  every agent it started, working or idle, like Claude's own agents. `/reload-plugins` doesn't: the restarted server
  takes the open tasks up again.
- **Permissions:** a permission request the agent makes opens a dialog for you (Allow, then Accept or Decline). It
  is your answer, not Claude's. When the request names commands, the dialog also offers "Don't ask again" for them.
- **A lost task:** Claude Code matches a task to the server that answered it, by that server's command and
  environment. A plugin update changes the plugin's folder, so after `/reload-plugins` Claude Code stops polling the
  tasks it had, without a notice. The agent keeps working. Its next request or report waits 30 seconds for a
  restarted server to take the task up (a reload with no update does), then comes as a message, and so does what
  follows. The next `answer_permission` or `set_permission_mode` for that agent while it works answers with a new
  task that follows it, and tells Claude so. Claude Code's own entry for the old task stays in `/tasks` until the
  session ends.
- **Where:** MCP tasks need Claude Code's terminal (v2.1.304 or later, protocol revision 2026-07-28), and are in
  public beta there. Elsewhere (`claude -p`, the VS Code extension, the desktop app, other agents), `start_agent`
  works as described above: it returns at once and the report comes as a message.
- **The Agent tool** always runs a Claude model, so an Agent call naming another harness (`telepathy:codex`,
  `codex`, `codex:<name>`) is stopped with a pointer to `start_agent`, unless a Claude agent or plugin goes by that name.
- **A finished task can't be stopped.** Once an agent has reported, its task is done and `TaskStop` says so, as for
  any finished agent. The agent waits for a follow-up until `stop_agent` or the end of the session.

## On another device

With the [bridge](devices.md) running, `start_agent` can start the agent on another of your devices:

```
start_agent(harness: "codex", device: "laptop", description: "Run the GPU tests", prompt: "…", cwd: "/Users/me/ml")
→ Started codex:run-the-gpu-tests@laptop [codex-h-run-the-gpu-tests@laptop], Codex in /Users/me/ml on laptop, …
```

- **Allow it there first.** Trusting a device lets its sessions message yours; starting programs is a separate yes.
  On the device that runs the agents: `telepathy bridge allow-agents <device>` (and `deny-agents` to take it back;
  `telepathy bridge forget` takes it back too). Until then a start is refused with that command. `telepathy bridge
  status` shows `may start agents here` on each device you allowed.
- **Where it works:** `cwd` is a folder on that device. Without one, it works in your folder when that path exists
  there too; otherwise the start fails and names folders sessions there work in.
- **It is that device's agent:** it runs there in its harness's auto mode, with that device's harnesses, sign-ins and
  files, as if you had started it there. Its transcript is on that device.
- **Reports, follow-ups, stopping, permissions:** the same as on this device. Reports and permission requests come
  over the bridge as messages from `<agent>:<name>@<device>`; `send_message`, `stop_agent` and `answer_permission`
  reach it by that address. In Claude Code's terminal it is a background task as above, with TaskStop and the
  permission dialog: the server polls that device's bridge every 2 seconds.
- **When the connection is lost:** the agent goes on working there, for as long as it takes. Its reports, its permission
  requests and what it sends your session with `send_message` are held on that device and delivered once, as soon as
  the two devices reach each other again. A background task stays open meanwhile, says since when the device can't
  be reached, and then gets the report. A permission request's 10 minutes start when it can be delivered. A message
  to any other session on a device out of reach still fails at once. `TaskStop` on such a task is passed on when
  the connection is back, as long as your session runs.
- **Lifetime:** it stops when the session that started it ends, 15 seconds after that session leaves the device's
  listing (10 minutes for other agents). While the starting device is out of reach, nobody can tell whether the
  session still runs, so the agent goes on, and this is checked when the device is back. If that device is no longer
  allowed to start agents there (`deny-agents`, `forget`), it is not waited for.
