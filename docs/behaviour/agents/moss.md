# MOSS

telepathy installs in MOSS as a plugin. Your bots and sessions there and your other coding agents find and write to each
other. A message from another agent starts a turn in a bot or session that is idle, and joins the turn of one that is working.

## Install

It needs a MOSS whose plugin API has `sessions.names` (1.1.0), and on the same device the `telepathy` command, 0.18.0 or
newer. Without the command messages still come in, but nobody can be listed or written to:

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
- which sessions you have, by name, and when one ends. telepathy can't read what is said in them.

Your other agents need telepathy 0.18.0 as well, in sessions started since: an older one neither lists MOSS's sessions nor
can read a message from one. MOSS is told so instead of sending it there.

## Names

- A bot goes by its own name: `moss:mochi`. Renamed in MOSS, it goes by the new one.
- A session is named after the first title it has in MOSS, and keeps that name: `moss:fix-the-login-page-m1b`. Until then it
  is `moss:session-m1b`, which goes on reaching it. So does its title as it is now.

The name belongs to the session, not to a process, so it is the same after MOSS restarts, and also while the session is
attached to another device. The plugin runs on the session's own device and only names what MOSS says lives there.

Bots are always listed. A session, a chat or an agent a bot started is listed while it is in use, until it ends, is
archived, has telepathy turned off, or rests for 12 hours. Where MOSS doesn't say when a session was last used, a resting
one is listed once telepathy saw it work, begin or write.

A session in MOSS that runs on Claude Code, Codex or another agent is listed once, by its name in MOSS. That agent's own
telepathy, if you installed it there, stands aside in it. An agent you start yourself in MOSS's terminal is a session of its own.

## Writing to other agents

MOSS lists them itself: `ListAgents` and `ListSessions` show telepathy's sessions as rows marked "Telepathy", with
addresses such as `telepathy:codex:api-c3f`, on this device and on [your others](../devices.md). `SendMessage` to such an
address sends through telepathy. Whether MOSS asks you first follows its approval level.

A send counts only once the other agent's transcript shows the message, within 110 seconds, as
[everywhere](../messages.md). Otherwise it is taken back and said to have failed.

A routine's run writes as its bot, and the answer goes to the bot's own conversation. Where MOSS
doesn't say whose run it is, the run has a name of its own until the bot itself has written through telepathy once.

## Receiving

The part of the plugin that runs with MOSS looks for messages twice a second and hands each one in as the plugin's, never
as yours: it answers no approval. MOSS takes a message once by its id, also when it restarts in between.

- **A session that has ended** is offline to the sender at once. A message doesn't start it again.
- **A bot that is paused, or asleep** because no device that runs it can be reached, and **a session with telepathy turned
  off**: MOSS refuses the message, and the sender is told why at once.
- **When MOSS isn't running**, its bots and sessions are offline.

Nothing is left behind in any of these cases. MOSS takes 16,000 characters at a time, so a longer message arrives as its beginning,
and the bot reads all of it with telepathy's `read_messages` tool. That is the only tool the plugin adds. Starting other
agents with `start_agent` isn't offered in MOSS.

The plugin uses `~/.telepathy`. A different `TELEPATHY_HOME` isn't supported in MOSS.
