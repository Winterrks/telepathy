import { z } from 'zod';
import { debugLog } from './debug.ts';
import { sendMessage } from './deliver.ts';
import { formatPeerList } from './listing.ts';
import { claimInbox, formatForReading, type Message, readArchived, recentArchived } from './messages.ts';
import { listPeers, type Peer } from './peers.ts';
import { resumeStoppedAgent, startableHarnesses } from '../agent/tools.ts';

/**
 * Telepathy tools, shared by the MCP server and by in-process plugins (OpenCode, Kilo Code) that register
 * native tools instead. `wait_for_messages` is registered only for Grok: other agents already have a host-owned
 * wake, and a blocking wait would hold their turn.
 */

/** How long wait_for_messages blocks when the caller omits timeoutMs. Stays under a 60s client cap. */
export const DEFAULT_WAIT_MS = 45_000;
/** Upper bound for timeoutMs. A host that allows a long tool call can pass anything up to this. */
export const MAX_WAIT_MS = 50 * 60_000;

/**
 * Returned, and nothing is claimed, when some other process is already the listener (Grok Build's monitor).
 * Claiming here would steal the line that monitor is about to print.
 */
export const ALREADY_LISTENING =
  "A listener is already delivering this session's messages. Leave it running; wait_for_messages would take messages that listener prints and block the turn.";

export interface ToolResult {
  text: string;
  isError?: boolean;
  /**
   * Machine-readable messages for clients that must not parse the status text. Empty means there is no message.
   * `from` is the sender's address (`claude:name`).
   */
  structured?: { messages: StoredMessage[] } | { devices: import('../bridge/console.ts').DeviceOptions[] };
}

export interface StoredMessage {
  id: string;
  from: string;
  sentAt: string;
  body: string;
}

/** What a subagent may do without asking: start_agent's `permissions`, and set_permission_mode's fields. */
const PERMISSIONS = {
  mode: z
    .enum(['auto', 'ask'])
    .optional()
    .describe(
      "Default \"auto\": the harness's own auto mode, or for one with none (Cursor, OpenCode, Kilo), telepathy's, where a reviewer " +
        'session of the same harness approves routine permission requests and the rest come to you. "ask" turns that reviewer off, ' +
        "so each request comes to you. A harness's own auto mode stays on either way",
    ),
  allow: z
    .array(z.string())
    .optional()
    .describe(
      'Command prefixes it may run without asking ("git status", "npm test", "ls"; every part of a command has to be allowed, and ' +
        '`cd` needs no entry), or Edit, Read, Search, Fetch for every request of that kind. On set_permission_mode it replaces the list; [] clears it',
    ),
  model: z.string().optional().describe("The reviewer's model, by id or a unique part of it. Default: the cheapest the harness offers, at medium effort"),
};

export const TOOLS = {
  list_peers: {
    title: 'List reachable agent sessions',
    description:
      'List the coding-agent sessions on this machine (Claude Code, Codex, Antigravity…) that you can message with send_message, with their address, [ref] and working directory. With the telepathy bridge running, sessions on your other devices are listed too, with addresses ending in @<device>.',
    args: {},
  },
  send_message: {
    title: 'Message another agent session',
    description:
      "Message another coding-agent session on this machine or on another device (see list_peers). It waits until the recipient's transcript shows the message, and it succeeds only then. It doesn't share your context, so make the message self-contained. For a session that is not Claude Code, use this tool rather than SendMessage. To an agent you started with start_agent that has stopped, it resumes that agent in its saved conversation first.",
    args: {
      to: z.string().describe('Recipient address like "codex:fix-auth" ("codex:fix-auth@laptop" on another device), or its [ref] like "codex-4242", from list_peers'),
      message: z.string().describe('The message text'),
    },
  },
  read_messages: {
    title: 'Read received messages',
    description:
      'Read messages other agent sessions sent to this session: any not yet shown, or one by id (for the full text of a long message). ' +
      'structuredContent.messages is the same messages as {id, from, sentAt, body}. An empty array means there is no message; the status text is not one.',
    args: {
      id: z.string().optional().describe('A message id such as "m-0mfx3k2a1-4f2a9c"'),
      limit: z.number().int().min(1).max(50).optional().describe('How many recent messages to show when none are new (default 3)'),
    },
  },
  list_options: {
    title: 'List installed ACP harnesses and models by device',
    description: 'List available ACP launchers, model IDs and effort choices here and on allowed devices. An ID with no version in it comes with the version it stands for, like `opus (Opus 5.6)`: pass either as the model. Uses a live session or session/options when available, otherwise a short session/new without a prompt. Omit both filters to see all devices and harnesses.',
    args: {
      harness: z.string().optional().describe('Only this ACP harness, e.g. codex or claude'),
      device: z.string().optional().describe('local for this machine, a device name such as laptop, or all'),
      environment: z.string().optional().describe('Alias for device'),
    },
  },
  set_model: {
    title: 'Change a running agent’s model or effort',
    description: 'Change the model, reasoning effort or both in an ACP agent this session started. With every harness it counts from the next turn of the agent: a turn that is already running, and a message that joins it, stay at the old settings, and the result says so. Use list_options to discover choices.',
    args: {
      agent: z.string().describe('Agent address from start_agent, including @device for a remote agent'),
      model: z.string().optional().describe('A model ID or unique part of it'),
      effort: z.string().optional().describe('An effort value offered by this harness'),
    },
  },
  start_agent: {
    title: 'Start an agent session',
    description:
      "Start a new coding-agent session (Codex, Claude Code, OpenCode, Copilot…) as your subagent, in its harness's ACP mode: on this machine, or with device on another of your devices that allows it. " +
      "It works in the background with telepathy's tools and returns at once with its address and transcript path. " +
      'Each time its turn ends, its final message comes back to you as a message from it, with the transcript path: do not wait or poll. ' +
      'Continue it with send_message to its address; stop it with stop_agent when you no longer need it. If it has stopped (stop_agent, a crash, your session restarting), send_message to it resumes it in its saved conversation. ' +
      "It runs in auto mode: its harness's own, or, for one with none over ACP (Cursor, OpenCode, Kilo), telepathy's, where a reviewer session of the same harness approves routine permission requests. " +
      'A request still left to decide comes to you: ask your user, then call answer_permission. permissions sets what it may do without asking. ' +
      'In Claude Code\'s terminal it is a background task instead: its report is the task\'s result, TaskStop stops it, and a permission request goes to your user in a dialog.',
    args: {
      harness: z.enum(startableHarnesses() as [string, ...string[]]).describe('Which coding agent to start'),
      description: z.string().describe('A short (3-5 word) description of what it is for; also its name unless name is set'),
      foreground: z.boolean().optional().describe('Open this session directly in the user’s local browser for them to follow and message. Use when the user wants to interact directly.'),
      prompt: z.string().default('').describe('Self-contained task. With foreground true, omit the prompt to let the user start the conversation.'),
      name: z.string().optional().describe('Its address name, as in "codex:<name>". Defaults to the description'),
      model: z.string().optional().describe('A model the harness offers, by id or a unique part of it (e.g. "opus", "gpt-5.5")'),
      effort: z.string().optional().describe('Reasoning effort, as the harness names it (low, medium, high, xhigh, max)'),
      cwd: z.string().optional().describe('Folder to work in. Defaults to yours (on another device, yours when that folder exists there too)'),
      device: z
        .string()
        .optional()
        .describe('Run it on another of your devices (as in "@<device>" addresses) instead of this one. That device must allow it: `telepathy bridge allow-agents <this device>` there'),
      isolation: z.enum(['worktree']).optional().describe('"worktree" gives it its own git worktree and branch; an unchanged one is removed when it stops'),
      permissions: z
        .object(PERMISSIONS)
        .optional()
        .describe("What it may do without asking you. Leave it out for auto mode and no allow list. Set what your user agreed to"),
    },
  },
  set_permission_mode: {
    title: "Change an agent's permissions",
    description:
      "Change what an agent this session started may do without asking you, while it runs (start_agent's permissions sets it " +
      "at the start): its allow list of command prefixes, and, for a harness with no auto mode of its own (Cursor, OpenCode, " +
      "Kilo), whether telepathy's auto mode is on. Fields you leave out stay as they are. Set what your user agreed to, or ask them first.",
    args: {
      agent: z.string().describe("The agent's address, as start_agent returned it"),
      ...PERMISSIONS,
    },
  },
  stop_agent: {
    title: 'Stop an agent session',
    description: 'Stop an agent this session started with start_agent. Its transcript stays.',
    args: {
      name: z.string().describe('Its address (e.g. "codex:fix-auth"), [ref], or name'),
    },
  },
  answer_permission: {
    title: 'Answer an agent permission request',
    description:
      "Answer a permission request from an agent this session started. Ask your user first: it is their decision, not yours.",
    args: {
      agent: z.string().describe('The agent\'s address, as in the request'),
      request: z.string().describe('The request id, as in the request'),
      allow: z.boolean().describe('true to allow, false to deny'),
      always: z
        .boolean()
        .optional()
        .describe("With allow true: also let it run this request's commands (by the prefixes the request names) without asking from now on"),
    },
  },
  set_waiter: {
    title: 'Turn waiting for messages on or off',
    description:
      "Turn telepathy's automatic waiting on or off for this task. It is on from the start, without calling this: at the end of every turn telepathy waits, and a message from another session starts the next turn. " +
      'While it waits WorkBuddy shows the task as "Thinking"; your user can still type. Turn it off when your user asks for that. Other sessions are then told that this task can\'t be woken while it is idle. The choice stays until it is changed.',
    args: {
      on: z.boolean().describe('true: wait for messages after every turn (the default). false: end turns normally'),
    },
  },
  wait_for_messages: {
    title: 'Wait for incoming messages',
    description:
      'Wait until another session messages this one, then return those messages (same rendering as read_messages). ' +
      `Blocks until a message arrives or timeoutMs elapses (default ${DEFAULT_WAIT_MS}, max ${MAX_WAIT_MS}). ` +
      'Grok Bot has no other wake: call this with a long timeoutMs (for example 300000) when the client allows it, handle the result, and call it again. ' +
      'A result with no messages only means this wait ended. ' +
      'Grok Build already wakes from its monitor tool: do not also call this. If a listener is already registered, the tool returns immediately and claims nothing.',
    args: {
      timeoutMs: z
        .number()
        .int()
        .min(0)
        .max(MAX_WAIT_MS)
        .optional()
        .describe(`How long to wait, in milliseconds. 0 returns immediately. Default ${DEFAULT_WAIT_MS}. Maximum ${MAX_WAIT_MS}.`),
    },
  },
} as const;

export function listPeersTool(self: Peer): ToolResult {
  return { text: formatPeerList(self, listPeers().filter((p) => p.id !== self.id)) };
}

export async function sendMessageTool(self: Peer, to: string, message: string): Promise<ToolResult> {
  // An agent this session started that has stopped goes on in its saved conversation, then gets the message.
  const resumed = await resumeStoppedAgent(self, to);
  if (resumed && 'error' in resumed) return { text: resumed.error, isError: true };
  const result = await sendMessage(self, resumed?.address ?? to, message);
  debugLog('tools', result.ok ? `sent ${result.message.id} to ${result.recipient.id}` : `send failed: ${result.error}`);
  const note = resumed ? `${resumed.note}\n` : '';
  return result.ok ? { text: `${note}${result.status}` } : { text: `${note}${result.error}`, isError: true };
}

const render = (title: string, messages: Message[]) => [title, ...messages.map((msg) => formatForReading(msg))].join('\n\n');

const stored = (msg: Message): StoredMessage => ({ id: msg.id, from: msg.from.address, sentAt: msg.sentAt, body: msg.body });

export function readMessagesTool(selfId: string, { id, limit }: { id?: string; limit?: number }): ToolResult & { structured: { messages: StoredMessage[] } } {
  const fresh = claimInbox(selfId);
  if (id) {
    const msg = fresh.find((m) => m.id === id) ?? readArchived(selfId, id);
    return msg
      ? { text: formatForReading(msg), structured: { messages: [stored(msg)] } }
      : { text: `No message with id ${id} was received by this session.`, isError: true, structured: { messages: [] } };
  }
  if (fresh.length) return { text: render(`${fresh.length} new message(s):`, fresh), structured: { messages: fresh.map(stored) } };
  const recent = recentArchived(selfId, limit ?? 3);
  return {
    text: recent.length ? render('No new messages. Most recent received:', recent) : 'No messages received yet.',
    structured: { messages: recent.map(stored) },
  };
}

/** What wait_for_messages says. Messages use the same rendering as read_messages. */
export function formatWaitResult(messages: Message[], reason: 'message' | 'timeout' | 'cancelled', timeoutMs: number): ToolResult {
  if (messages.length) {
    return { text: render(`${messages.length} new message(s):`, messages), structured: { messages: messages.map(stored) } };
  }
  const text =
    reason === 'cancelled'
      ? 'Wait cancelled before a message arrived. Call wait_for_messages again to keep listening.'
      : timeoutMs <= 0
        ? 'No messages waiting. Call wait_for_messages again to keep listening.'
        : `No messages arrived within ${timeoutMs}ms. Call wait_for_messages again to keep listening.`;
  return { text, structured: { messages: [] } };
}
