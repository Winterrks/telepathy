# MOSS

telepathy installs in MOSS as a plugin. Your bots and sessions there and your other coding agents find and write to each
other. A message from another agent starts a turn in a bot or session that is idle, and joins the turn of one that is working.

## Install

It needs a MOSS whose plugin API is 1.1.0 or newer, and on the same device a `telepathy` command newer than 0.17.2, which
doesn't know MOSS yet. Without it messages still come in, but nobody can be listed or written to:

```sh
npm install -g telepathy-cli@latest
```

The plugin is the folder `moss/` of this repository:

```sh
moss plugin install ./telepathy/moss
```

MOSS then shows a card that says what the plugin may do, and it runs once you say yes there. Install it on each device
whose bots and sessions should have it.

What the card names, and why:

- the folder `~/.telepathy`, where every agent's messages and names are;
- the program `telepathy`, run outside MOSS's sandbox when a bot or session lists the other agents or writes to one:
  only that way can telepathy see that the other agent really got the message;
- your bots and code sessions: which ones there are, their names, and whether they have ended or sleep. MOSS has no
  permission for that alone, so its card says the plugin reads your code sessions. telepathy never asks for what was said
  in them.

## Names

- A bot goes by its own name: `moss:mochi`. Renamed in MOSS, it goes by the new one.
- A session is named after its repository, or its title when it has none, and keeps that name: `moss:webshop-m1b`. Its
  title in MOSS reaches it too.

The name belongs to the session, not to a process, so it is the same after MOSS restarts, and also while the session is
attached to another device. The plugin runs on the bot's or session's own device and only names what lives there, so
nothing gets a second name elsewhere.

Bots are always listed. A session, a chat or an agent a bot started is listed while it is in use: one that ended, was archived, or was idle for 12 hours
isn't.

## Writing to other agents

MOSS lists them itself: `ListAgents` and `ListSessions` show telepathy's sessions as rows marked "Telepathy", with
addresses such as `telepathy:codex:api-c3f`, on this device and on [your others](../devices.md). `SendMessage` to such an
address sends through telepathy. Whether MOSS asks you first follows its approval level.

A send counts only once the other agent's transcript shows the message, as [everywhere](../messages.md). MOSS waits 30
seconds for a plugin where other agents wait 110, so telepathy confirms within about 26 seconds, or withdraws the message
and says it failed. An agent that takes longer to see one, such as a Codex or Copilot session in the middle of a long turn, can
therefore fail from MOSS where it would still succeed from Claude Code.

A routine's run writes as its bot, and the answer goes to the bot's own conversation.

## Receiving

The part of the plugin that runs with MOSS looks for messages twice a second and hands each one in as the plugin's, never
as yours: it answers no approval. MOSS takes a message once by its id, also when it restarts in between.

- **A session that has ended** is offline to the sender at once. A message doesn't start it again.
- **A bot that is paused, or asleep** because its device can't be reached, can't be woken: the sender is told so at once.
- **When MOSS isn't running**, its bots and sessions are offline.

Nothing is left behind in any of these cases. MOSS takes 16,000 characters at a time, so a longer message arrives as its beginning,
and the bot reads all of it with telepathy's `read_messages` tool. That is the only tool the plugin adds. Starting other
agents with `start_agent` isn't offered in MOSS.

## Good to know

- A session in MOSS that runs on Claude Code or Codex can also load that agent's own telepathy plugin, if you installed it
  there. It may then be listed twice, once as `moss:` and once as `claude:` or `codex:`. Use the `moss:` address.
- If you turn telepathy off for one bot in MOSS, that bot can't write to other agents any more, but they can still write to
  it: MOSS doesn't tell a plugin where it was turned off.
- The plugin uses `~/.telepathy`. A different `TELEPATHY_HOME` isn't supported in MOSS.
