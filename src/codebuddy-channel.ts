import fs from 'node:fs';
import path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/server';
import { transcriptHasMarker } from './core/confirm.ts';
import { debugLog } from './core/debug.ts';
import { claimInbox, formatAsUserTurn, isHosted, type Message, messageMarker, writeToInbox } from './core/messages.ts';
import { archiveDir, ensureDir, envDurationMs, inboxDir } from './core/paths.ts';
import { clearListener, isDeliveryOwner, listenerPid, readPeer, registerListener } from './core/peers.ts';
import { peerStatus } from './core/status.ts';

/** The capability CodeBuddy Code looks for, under the name Claude Code gave it. */
export const CHANNEL_CAPABILITY = { 'claude/channel': {} };

/** How long an idle session may take to show a channel message in its transcript before the hooks take over. */
const landMs = () => envDurationMs('TELEPATHY_CHANNEL_LAND_MS', 10_000);

/**
 * CodeBuddy Code takes a message from an MCP server's channel: it starts a turn when the session is idle, and
 * during a turn the model gets it, as a message of its own, after the running tool call. This server is then the
 * session's listener and the hooks stay out of the way.
 *
 * CodeBuddy can be started with a list of allowed channels that leaves this one out, and it says nothing when it
 * drops a message. So each one is looked for in the session's transcript. If an idle session doesn't show it, the
 * message goes back to the inbox, this stops listening, and the hooks hand messages over at the next turn.
 */
export function attachCodebuddyChannel(server: McpServer, currentId: () => string, agentPid: number): () => void {
  let dropped = false;
  let listening: string | undefined;
  let watcher: fs.FSWatcher | undefined;
  const posted = new Map<string, { message: Message; peerId: string; at: number }>();

  const leave = () => {
    watcher?.close();
    watcher = undefined;
    if (listening) clearListener(listening);
    listening = undefined;
  };

  const fallBack = () => {
    dropped = true;
    leave();
    for (const { message, peerId } of posted.values()) {
      // Withdrawn meanwhile: its sender was already told it did not arrive.
      const claimed = path.join(archiveDir(peerId), `${message.id}.json`);
      if (!fs.existsSync(claimed)) continue;
      writeToInbox(message);
      fs.rmSync(claimed, { force: true });
    }
    posted.clear();
    debugLog('server', 'codebuddy dropped a channel message; its hooks deliver from now on');
  };

  const look = () => {
    if (dropped) return;
    const id = currentId();
    const peer = readPeer(id);
    // Without the session id a hook reports there is no transcript to check. A host delivers for its own sessions.
    if (!server.isConnected() || !peer?.sessionId || isHosted(id) || !isDeliveryOwner(id, agentPid)) return leave();
    if (listening !== id || listenerPid(id) !== process.pid) {
      leave();
      registerListener('codebuddy', agentPid, id);
      listening = id;
      try {
        watcher = fs.watch(ensureDir(inboxDir(id)), look);
        watcher.on('error', () => watcher?.close());
        watcher.unref();
      } catch {
        // the interval below still looks
      }
    }
    for (const message of claimInbox(id)) {
      posted.set(message.id, { message, peerId: id, at: Date.now() });
      const params = { content: formatAsUserTurn(message), meta: { sender: message.from.address } };
      server.server.notification({ method: 'notifications/claude/channel', params } as never).then(
        () => debugLog('server', `channel: posted ${message.id}`),
        (err: Error) => {
          debugLog('server', `channel: ${err.message}`);
          fallBack();
        },
      );
    }
    for (const [messageId, entry] of posted) {
      if (transcriptHasMarker(readPeer(entry.peerId), messageMarker(messageId))) posted.delete(messageId);
      // A busy session shows it only after its running tool call, which can take as long as it likes.
      else if (peerStatus(peer)?.status === 'idle' && Date.now() - entry.at > landMs()) return fallBack();
    }
  };

  const poll = setInterval(look, 1000);
  poll.unref();
  process.once('exit', leave);
  return look;
}
