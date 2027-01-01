import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { archiveDir, ensureDir, inboxDir, peerDir, readJson, withdrawnDir, writeJsonAtomic } from './paths.ts';
import { agentLabel, type Peer, peerRef } from './peers.ts';
import type { Agent } from './proc.ts';
import { escapeTelepathyTags, noteTag, PEER_MESSAGE_TAG, tagAttr } from './tags.ts';

export interface Party {
  id: string;
  agent: Agent;
  name: string;
  address: string;
}

export interface Message {
  id: string;
  from: Party;
  to: Party;
  body: string;
  sentAt: string;
  /** For a message to Codex: its item in Codex's own queue, which delivers it as a turn, and that queue's thread. */
  codexQueueId?: string;
  codexThreadId?: string;
  /**
   * Epoch ms after which this copy must not be handed to the recipient.
   * The sender's confirm deadline. A later retry, including one that already claimed the inbox, stops.
   */
  deliverBy?: number;
  /** `agent-result`: a turn of an agent this session started ended. `permission`: that agent asks for permission. */
  kind?: 'agent-result' | 'permission';
  /** That agent's transcript, for `agent-result` and `permission`. */
  transcript?: string;
}

export const MAX_MESSAGE_CHARS = 100_000;
const ARCHIVE_KEEP = 200;
const MSG_FILE_RE = /^m-[0-9a-z]+-[0-9a-f]+\.json$/;

export const partyOf = (peer: Peer): Party => ({ id: peer.id, agent: peer.agent, name: peer.name, address: peer.address });

/** Time-sortable id, so inbox order is send order. */
export function newMessageId(): string {
  return `m-${Date.now().toString(36).padStart(9, '0')}-${crypto.randomBytes(3).toString('hex')}`;
}

export function writeToInbox(msg: Message): void {
  writeJsonAtomic(path.join(inboxDir(msg.to.id), `${msg.id}.json`), msg);
}

export function archiveMessage(msg: Message): void {
  writeJsonAtomic(path.join(archiveDir(msg.to.id), `${msg.id}.json`), msg);
  pruneArchive(msg.to.id);
}

/** True when the sender already withdrew this id, or its confirm deadline has passed. */
export function deliveryBlocked(peerId: string, msg: Message, now = Date.now()): boolean {
  if (fs.existsSync(path.join(withdrawnDir(peerId), `${msg.id}.json`))) return true;
  return typeof msg.deliverBy === 'number' && Number.isFinite(msg.deliverBy) && now >= msg.deliverBy;
}

/**
 * Moves an inbox or archive copy into `withdrawn/` and removes both sources.
 * The withdrawn file is the marker a later send checks. A missing id is left missing.
 */
export function withdrawEverywhere(peerId: string, messageId: string): 'withdrawn' | 'claimed' | 'missing' {
  const file = `${messageId}.json`;
  const dest = path.join(ensureDir(withdrawnDir(peerId)), file);
  const sources = [path.join(inboxDir(peerId), file), path.join(archiveDir(peerId), file)];
  if (!fs.existsSync(dest)) {
    for (const src of sources) {
      try {
        fs.renameSync(src, dest);
        break;
      } catch {
        // not in this directory, or the other racer took it
      }
    }
  }
  for (const src of sources) {
    try {
      if (fs.existsSync(src)) fs.rmSync(src, { force: true });
    } catch {
      // still held
    }
  }
  if (fs.existsSync(dest)) return 'withdrawn';
  if (sources.some((src) => fs.existsSync(src))) return 'claimed';
  return 'missing';
}

/**
 * The recipient's host can't hand this message over, now or later: taken back with why, which the waiting sender
 * reads (confirm.ts) and is told at once.
 */
export function refuseMessage(peerId: string, messageId: string, why: string): void {
  if (withdrawEverywhere(peerId, messageId) !== 'withdrawn') return;
  const file = path.join(withdrawnDir(peerId), `${messageId}.json`);
  writeJsonAtomic(file, { ...readJson<Message>(file), refused: why });
}

/** Why the recipient's host refused this message, if it did. */
export function refusalOf(peerId: string, messageId: string): string | undefined {
  const why = readJson<{ refused?: unknown }>(path.join(withdrawnDir(peerId), `${messageId}.json`))?.refused;
  return typeof why === 'string' ? why : undefined;
}

/**
 * Moves every pending inbox message to the archive and returns the ones this call moved.
 * The rename is atomic, so when two consumers race for a message exactly one of them gets it.
 * A withdrawn or expired message is not returned. It stays in `withdrawn/`.
 * Ids in `skip` stay in the inbox: the ACP host already submitted them as the prompt.
 */
export function claimInbox(peerId: string, skip?: ReadonlySet<string>): Message[] {
  let files: string[];
  try {
    files = fs.readdirSync(inboxDir(peerId)).filter((f) => MSG_FILE_RE.test(f)).sort();
  } catch {
    return [];
  }
  const claimed: Message[] = [];
  for (const file of files) {
    const id = file.slice(0, -'.json'.length);
    // The ACP host already submitted this id as the prompt. Leave it for that turn to archive.
    if (skip?.has(id)) continue;
    const target = path.join(ensureDir(archiveDir(peerId)), file);
    try {
      fs.renameSync(path.join(inboxDir(peerId), file), target);
    } catch {
      continue; // another consumer claimed it first
    }
    const msg = readJson<Message>(target);
    if (!msg) continue;
    if (deliveryBlocked(peerId, msg)) {
      withdrawEverywhere(peerId, msg.id);
      continue;
    }
    claimed.push(msg);
  }
  if (claimed.length) pruneArchive(peerId);
  return claimed;
}

/** The inbox, oldest first, without claiming anything. */
export function pendingMessages(peerId: string): Message[] {
  let files: string[];
  try {
    files = fs.readdirSync(inboxDir(peerId)).filter((f) => MSG_FILE_RE.test(f)).sort();
  } catch {
    return [];
  }
  const pending: Message[] = [];
  for (const file of files) {
    const msg = readJson<Message>(path.join(inboxDir(peerId), file));
    if (!msg) continue;
    if (deliveryBlocked(peerId, msg)) {
      withdrawEverywhere(peerId, msg.id);
      continue;
    }
    pending.push(msg);
  }
  return pending;
}

/** Moves one message from the inbox to the archive without handing it to anyone. */
export function archivePending(peerId: string, id: string): void {
  try {
    fs.renameSync(path.join(inboxDir(peerId), `${id}.json`), path.join(ensureDir(archiveDir(peerId)), `${id}.json`));
  } catch {
    // already claimed
  }
}

/**
 * Moves a message into the archive from the inbox or from `withdrawn/`. A marker that arrives in the grace
 * window has already been withdrawn; that copy is still the delivery and belongs in the archive.
 */
export function archiveSettled(peerId: string, id: string): void {
  const dest = path.join(ensureDir(archiveDir(peerId)), `${id}.json`);
  for (const dir of [inboxDir(peerId), withdrawnDir(peerId)]) {
    try {
      fs.renameSync(path.join(dir, `${id}.json`), dest);
      return;
    } catch {
      // not in this directory
    }
  }
}

export function pendingCount(peerId: string): number {
  try {
    return fs.readdirSync(inboxDir(peerId)).filter((f) => MSG_FILE_RE.test(f)).length;
  } catch {
    return 0;
  }
}

export function readArchived(peerId: string, id: string): Message | undefined {
  if (!/^m-[0-9a-z]+-[0-9a-f]+$/.test(id)) return undefined;
  return readJson<Message>(path.join(archiveDir(peerId), `${id}.json`));
}

export function recentArchived(peerId: string, limit: number): Message[] {
  let files: string[];
  try {
    files = fs.readdirSync(archiveDir(peerId)).filter((f) => MSG_FILE_RE.test(f)).sort();
  } catch {
    return [];
  }
  return files
    .slice(-limit)
    .map((f) => readJson<Message>(path.join(archiveDir(peerId), f)))
    .filter((m): m is Message => !!m);
}

function pruneArchive(peerId: string): void {
  try {
    const files = fs.readdirSync(archiveDir(peerId)).filter((f) => MSG_FILE_RE.test(f)).sort();
    for (const f of files.slice(0, Math.max(0, files.length - ARCHIVE_KEEP))) {
      fs.rmSync(path.join(archiveDir(peerId), f), { force: true });
    }
  } catch {
    // nothing to prune
  }
}

/** Escaped like the body: a sender relayed from another device must not be able to close the tag in a header line. */
const describeSender = (from: Party) => escapeTelepathyTags(`${agentLabel(from.agent)} session ${peerRef(from)}`);

/** A token copied into every delivered rendering so a transcript search can prove this message arrived. */
export const messageMarker = (id: string) => `telepathy-id:${id}`;

/** The opening `<telepathy-peer-message …>`: who sent it, where a reply goes, and the id. */
function openTag(msg: Message, extra: Record<string, string> = {}): string {
  const attrs: Record<string, string> = {
    id: msg.id,
    from: peerRef(msg.from),
    agent: agentLabel(msg.from.agent),
    'reply-to': msg.from.address,
    ...(msg.kind ? { kind: msg.kind } : {}),
    ...(msg.transcript ? { transcript: msg.transcript } : {}),
    ...extra,
  };
  const text = Object.entries(attrs)
    .map(([key, value]) => `${key}="${tagAttr(value)}"`)
    .join(' ');
  return `<${PEER_MESSAGE_TAG} ${text}>`;
}

const closeTag = `</${PEER_MESSAGE_TAG}>`;

/** If `peerId` is a `start_agent` subagent, the address of the parent session that started it. */
/** Whether a host runs this session (`start_agent`, `telepathy run`) and sends what arrives as its next prompt. */
export function isHosted(id: string | undefined): boolean {
  return !!id && fs.existsSync(path.join(peerDir(id), 'hosted.json'));
}

export function hostedParent(id: string | undefined): string | undefined {
  if (!id) return undefined;
  const parent = readJson<{ parent?: unknown }>(path.join(peerDir(id), 'hosted.json'))?.parent;
  return typeof parent === 'string' && parent ? parent : undefined;
}

/**
 * Text handed to an agent as a user turn (Codex's queue, an in-process plugin's injected prompt). It shows
 * up where the user's own prompts do, so the tag and the first line say plainly that another agent wrote it,
 * mirroring how Claude Code labels cross-session messages.
 */
export function formatAsUserTurn(msg: Message, reply?: string): string {
  const toParent =
    !reply && hostedParent(msg.to?.id) === msg.from.address
      ? `Do not call send_message to reply to ${escapeTelepathyTags(msg.from.address)}: end your turn with your final report as your last message, and telepathy will deliver it.`
      : undefined;
  return [
    openTag(msg),
    `Message from ${describeSender(msg.from)}.`,
    messageMarker(msg.id),
    `It was sent by another AI agent through the telepathy plugin, not typed by your user. ` +
      (reply ?? toParent ?? `To reply, call the telepathy send_message tool with to: "${escapeTelepathyTags(msg.from.address)}".`),
    '',
    escapeTelepathyTags(msg.body),
    closeTag,
  ].join('\n');
}

/**
 * Socket body for Claude. Claude wraps a socket post as "Another Claude session sent a message" and reads
 * `from-name` on this tag for the sender it shows. The name is the real harness and peer, so a Codex or
 * OpenCode sender is not labeled as Claude.
 */
export function formatForClaudeSocket(msg: Message): string {
  const name = `${agentLabel(msg.from.agent)} session ${peerRef(msg.from)}`
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/["<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  const body = formatAsUserTurn(msg).replace(/<(\/?cross-session-message\b)/gi, '<\\$1');
  return `<cross-session-message from-name="${name}">\n${body}\n</cross-session-message>`;
}

/**
 * Messages handed over by a hook, as context for the next model call or as the prompt that continues a turn.
 * Hooks can't carry much (Copilot caps it at 10 KB), so long messages come as a preview plus read_messages.
 */
export function formatForContext(messages: Message[], { lead: withLead = true, inlineLimit = 4000 } = {}): string {
  // Delivered next to the user's prompt or a tool result, a message is easy to overlook; say what to do with it.
  const lead = noteTag(
    'inbox',
    `${messages.length === 1 ? 'A new message' : `${messages.length} new messages`} from another AI agent ` +
      "session (not your user). Deal with it alongside your current work: reply with send_message if it asks for something.",
  );
  const bodies = messages
    .map((msg) => {
      if (msg.body.length <= inlineLimit) return formatAsUserTurn(msg);
      const preview: Message = {
        ...msg,
        body:
          `${msg.body.slice(0, 1500)}…\n\n(First 1500 of ${msg.body.length} characters. Call read_messages with id ` +
          `"${msg.id}" for the full text.)`,
      };
      return formatAsUserTurn(preview);
    })
    .join('\n\n');
  return withLead ? `${lead}\n\n${bodies}` : bodies;
}

/** One stdout line for the Claude Code monitor; each line becomes one notification for Claude. */
export function formatMonitorLine(msg: Message, inlineLimit = 4000): string {
  const header =
    `${openTag(msg)}New message ${msg.id} (${messageMarker(msg.id)}) from ${describeSender(msg.from)}, sent by another AI agent (not your user). ` +
    `To reply, call the telepathy send_message tool with to: "${escapeTelepathyTags(msg.from.address)}".`;
  const flat = (s: string) => escapeTelepathyTags(s).replace(/\r\n|\r|\n/g, '\\n');
  if (msg.body.length <= inlineLimit) {
    return `${header} Text (line breaks shown as \\n): ${flat(msg.body)}${closeTag}`;
  }
  const preview = flat(msg.body.slice(0, 1500));
  return (
    `${header} Text (first 1500 of ${msg.body.length} characters; call read_messages with id "${msg.id}" ` +
    `for the full text): ${preview}…${closeTag}`
  );
}

/** Full rendering for the read_messages tool. */
export function formatForReading(msg: Message, reply = `reply with send_message to: "${escapeTelepathyTags(msg.from.address)}"`): string {
  return [
    openTag(msg, { 'sent-at': msg.sentAt }),
    messageMarker(msg.id),
    `(from ${describeSender(msg.from)}; ${reply})`,
    escapeTelepathyTags(msg.body),
    closeTag,
  ].join('\n');
}
