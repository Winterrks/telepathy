import fs from 'node:fs';
import path from 'node:path';
import { isAgentProcess, type Agent } from '../core/agents.ts';
import { archiveSettled, formatAsUserTurn, pendingMessages } from '../core/messages.ts';
import { archiveDir, ensureDir, inboxDir, peerDir, peersDir, readJson, stateDir, withdrawnDir, writeJsonAtomic } from '../core/paths.ts';
import { clearProcessListCache, commandLines, descendantPids, isAlive, procStart, processTable, resolveCopilotPid } from '../core/proc.ts';
import {
  copilotEventsFile,
  focusSessionOwner,
  linkAgentProcess,
  notePeerExit,
  peerId,
  readPeer,
  readSession,
  registerListener,
  registerSession,
  registerStableName,
  sessionPeerId,
  slugify,
} from '../core/peers.ts';

export interface HeadlessRecord {
  name: string;
  slug: string;
  agent: Agent;
  peerId: string;
  pid: number;
  procStart?: string;
  cwd: string;
  logFile: string;
  harnessSessionId?: string;
  startedAt: string;
}

const headlessDir = () => path.join(stateDir(), 'headless');
export const headlessRecordPath = (agent: Agent, slug: string) => path.join(headlessDir(), `${agent}-${slug}.json`);
export const headlessLogPath = (agent: Agent, slug: string) => path.join(headlessDir(), `${agent}-${slug}.log`);

export function readHeadlessRecord(agent: Agent, slug: string): HeadlessRecord | undefined {
  return readJson<HeadlessRecord>(headlessRecordPath(agent, slug));
}

export function writeHeadlessRecord(record: HeadlessRecord): void {
  writeJsonAtomic(headlessRecordPath(record.agent, record.slug), record);
}

export function listHeadlessRecords(): HeadlessRecord[] {
  let names: string[] = [];
  try {
    names = fs.readdirSync(headlessDir());
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith('.json'))
    .map((name) => readJson<HeadlessRecord>(path.join(headlessDir(), name)))
    .filter((record): record is HeadlessRecord => !!record && typeof record.pid === 'number');
}

/** Live headless peers, one line each. `telepathy ps`. */
export function formatHeadlessPs(): string {
  const live = listHeadlessRecords().filter((record) => isAlive(record.pid));
  if (!live.length) return 'No headless peers are running.';
  const lines = ['name\tagent\tpeer\tpid\tcwd\tlog'];
  for (const record of live) {
    lines.push([record.slug, record.agent, record.peerId, String(record.pid), record.cwd, record.logFile].join('\t'));
  }
  return lines.join('\n');
}

/** SIGTERM the supervisor `telepathy run --headless` recorded under this name. */
export function stopHeadless(query: string): number {
  const slug = slugify(query);
  const live = listHeadlessRecords().filter((record) => isAlive(record.pid));
  const matches = live.filter(
    (record) =>
      record.slug === slug ||
      record.name === query ||
      record.peerId === query ||
      `${record.agent}:${record.slug}` === query ||
      `${record.agent}:${record.name}` === query,
  );
  if (matches.length === 0) {
    console.error(`telepathy: no running headless peer matches ${JSON.stringify(query)}.`);
    return 1;
  }
  if (matches.length > 1) {
    console.error(`telepathy: ${query} matches ${matches.map((record) => `${record.agent}:${record.slug}`).join(', ')}. Pass agent:name.`);
    return 1;
  }
  const record = matches[0];
  try {
    process.kill(record.pid, 'SIGTERM');
  } catch (err) {
    console.error(`telepathy: could not stop ${record.agent}:${record.slug}: ${(err as Error).message}`);
    return 1;
  }
  console.log(`stopped ${record.agent}:${record.slug} (pid ${record.pid})`);
  return 0;
}

const harnessSessionFile = (peerId: string) => path.join(peerDir(peerId), 'harness-session.json');

/** The harness's own session id for this stable peer, kept across restarts. Not the telepathy id. */
export function recallHarnessSession(peerId: string): string | undefined {
  const id = readJson<{ id?: unknown }>(harnessSessionFile(peerId))?.id;
  return typeof id === 'string' && id ? id : undefined;
}

export function rememberHarnessSession(peerId: string, harnessSessionId: string): void {
  writeJsonAtomic(harnessSessionFile(peerId), { id: harnessSessionId });
}

export function writeHosted(peerId: string, parent?: string): void {
  writeJsonAtomic(path.join(peerDir(peerId), 'hosted.json'), {
    pid: process.pid,
    procStart: procStart(process.pid),
    ...(parent ? { parent } : {}),
  });
}

export function clearHosted(peerId: string): void {
  try {
    fs.rmSync(path.join(peerDir(peerId), 'hosted.json'), { force: true });
  } catch {
    // already gone
  }
}

export interface HostedPeer {
  peerId: string;
  slug: string;
  address: string;
}

/**
 * A stable peer id from `--name` (`<agent>-h-<slug>`), or a pid-scoped id when the run is interactive and unnamed.
 * `hosted.json` is what keeps a Codex thread listed: the slug is not a writer lock.
 */
export function registerHostedPeer(agent: Agent, cwd: string, name?: string): HostedPeer {
  const slug = name ? slugify(name) || `${agent}-headless` : '';
  const sessionId = slug ? `h-${slug}` : `h-pid${process.pid}`;
  const peerId = sessionPeerId(agent, process.pid, sessionId);
  registerSession(agent, process.pid, { sessionId, cwd, source: 'plugin' });
  if (slug) registerStableName(agent, peerId, slug);
  registerListener(agent, process.pid, peerId);
  writeHosted(peerId);
  const peer = readPeer(peerId);
  return { peerId, slug: slug || sessionId, address: peer?.address ?? `${agent}:${slug || sessionId}` };
}

/**
 * The harness session is known as soon as `session/new` or `session/load` returns, before Copilot's
 * hook runs. Register that peer now. Otherwise the plugin's server lists `copilot-<pid>` and a send
 * sits there until the first prompt, while the pump watches `copilot-<session id>`.
 * The listener is this process: it pumps the inbox into the live session.
 *
 * npm Copilot's ACP child is `node …/.bin/copilot`. The real CLI is that process's child, and the
 * plugin server registers `copilot-<real pid>` with the same name. Claim the real pid, and point
 * every other `copilot-<pid>` in the tree at the session, without making the launcher an owner.
 */
export function claimPluginSession(agent: Agent, childPid: number, sessionId: string, cwd: string, name?: string): string {
  if (agent === 'copilot') return claimCopilotSession(childPid, sessionId, cwd, name);
  const id = sessionPeerId(agent, childPid, sessionId);
  registerSession(agent, childPid, { sessionId, cwd, source: 'plugin' });
  if (name) registerStableName(agent, id, name);
  registerListener(agent, childPid, id);
  return id;
}

/**
 * The harness of a session telepathy hosts has been closed for a while (src/agent/rest.ts). The session stays this
 * process's until the harness is back and {@link claimPluginSession} hands it over.
 */
export function holdPluginSession(agent: Agent, id: string, sessionId: string, cwd: string, pid = process.pid): void {
  registerSession(agent, pid, { sessionId, cwd, source: 'plugin' }, id);
  focusSessionOwner(id, pid);
  registerListener(agent, pid, id);
}

function claimCopilotSession(spawnedPid: number, sessionId: string, cwd: string, name?: string): string {
  const id = bindCopilotSession(spawnedPid, sessionId, cwd, name);
  const home = process.env.TELEPATHY_HOME;
  // The plugin server can start just after session/new. A second look links that pid too.
  for (const ms of [200, 800]) {
    const timer = setTimeout(() => {
      try {
        if (process.env.TELEPATHY_HOME !== home) return;
        if (!readSession(id)) return;
        bindCopilotSession(spawnedPid, sessionId, cwd, name);
      } catch {
        // the hook still links the real pid on the first prompt
      }
    }, ms);
    timer.unref();
  }
  return id;
}

function bindCopilotSession(spawnedPid: number, sessionId: string, cwd: string, name?: string): string {
  clearProcessListCache();
  const agentPid = resolveCopilotPid(spawnedPid);
  const id = sessionPeerId('copilot', agentPid, sessionId);
  const previous = readSession(id);
  registerSession('copilot', agentPid, {
    sessionId,
    cwd: cwd || previous?.cwd,
    source: previous?.source === 'hook' ? 'hook' : 'plugin',
    transcriptPath: previous?.transcriptPath || copilotEventsFile(sessionId),
  });
  // registerSession appends. Drop the launcher if an earlier pass claimed it.
  focusSessionOwner(id, agentPid);
  if (name) registerStableName('copilot', id, name);
  registerListener('copilot', agentPid, id);
  linkCopilotPlaceholders(spawnedPid, agentPid, id);
  return id;
}

/** `link.json` on the launcher and any other `copilot-<pid>` under it, so they are not a second peer. */
function linkCopilotPlaceholders(spawnedPid: number, agentPid: number, sessionPeer: string): void {
  const lines = commandLines(0);
  const table = processTable(0);
  for (const pid of descendantPids(spawnedPid)) {
    if (pid === agentPid) continue;
    const info = table.get(pid);
    const line = lines.get(pid) ?? '';
    const looksCopilot = !!info && isAgentProcess('copilot', info.comm, () => line);
    const listed = fs.existsSync(peerDir(peerId('copilot', pid)));
    if (pid !== spawnedPid && !looksCopilot && !listed) continue;
    linkAgentProcess('copilot', pid, sessionPeer);
  }
}

/** Peer id `--name` will use, before this process registers. Used to resume the harness session. */
export function namedPeerId(agent: Agent, name: string): { peerId: string; slug: string } {
  const slug = slugify(name) || `${agent}-headless`;
  return { peerId: sessionPeerId(agent, process.pid, `h-${slug}`), slug };
}

export function appendTranscript(peerId: string, text: string): void {
  const file = path.join(ensureDir(peerDir(peerId)), 'delivery-transcript.jsonl');
  fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), text }) + '\n');
}

/**
 * The plugin's peer, when the host did not register one of its own. A stable name matches `identity.json`.
 * A harness session id matches `session.json`. Either is the inbox the host pumps.
 */
export function pluginInboxPeerId(agent: Agent, name?: string, sessionId?: string): string | undefined {
  const slug = name ? slugify(name) : undefined;
  let names: string[] = [];
  try {
    names = fs.readdirSync(peersDir());
  } catch {
    return undefined;
  }
  let byName: string | undefined;
  let bySession: string | undefined;
  for (const id of names) {
    if (!id.startsWith(`${agent}-`)) continue;
    const session = readSession(id);
    if (session?.agent !== agent) continue;
    if (slug) {
      const ident = readJson<{ name?: string }>(path.join(peerDir(id), 'identity.json'));
      if (ident?.name === slug) byName = id;
    }
    if (sessionId && session.sessionId === sessionId) bySession = id;
  }
  // The harness session is the inbox this host is driving. A second peer that only shares the name
  // (the pid placeholder, or a previous run) must not take the pump.
  return bySession ?? byName;
}

/**
 * Injects inbox messages one at a time. `inject` receives checks it must run immediately before the
 * irreversible submit (stdin write, turn, HTTP prompt, or `session/prompt`). The delivery marker is
 * written after `inject` accepts. A hook that already archived the inbox file is not a recall.
 * `fail()` moves the file to `withdrawn/`, and that copy must not become a success or stay queued.
 */
export function startInboxPump(
  peerId: string | (() => string | undefined),
  inject: (text: string, stillPending: () => boolean, withdrawn?: () => boolean, claim?: () => boolean) => Promise<boolean>,
): () => void {
  const resolve = typeof peerId === 'function' ? peerId : () => peerId;
  const done = new Set<string>();
  let running = false;
  let lastId: string | undefined;
  const tick = async () => {
    if (running) return;
    const id = resolve();
    if (!id) return;
    lastId = id;
    running = true;
    try {
      for (const msg of pendingMessages(id)) {
        if (done.has(msg.id)) continue;
        const file = path.join(inboxDir(id), `${msg.id}.json`);
        const withdrawnFile = path.join(withdrawnDir(id), `${msg.id}.json`);
        const pending = () => fs.existsSync(file);
        const withdrawn = () => fs.existsSync(withdrawnFile);
        if (!pending()) {
          done.add(msg.id);
          continue;
        }
        const text = formatAsUserTurn(msg);
        // Settles the inbox copy as the host sends it: whoever renames it first delivers it.
        const claim = () => {
          try {
            fs.renameSync(file, path.join(ensureDir(archiveDir(id)), `${msg.id}.json`));
            return true;
          } catch {
            return false;
          }
        };
        const ok = await inject(text, pending, withdrawn, claim);
        if (withdrawn()) {
          done.add(msg.id);
          continue;
        }
        if (!ok) {
          if (!pending()) done.add(msg.id);
          else return;
          continue;
        }
        appendTranscript(id, text);
        if (pending()) archiveSettled(id, msg.id);
        done.add(msg.id);
      }
    } catch {
      // the next tick tries again; a dead agent makes inject return false
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), 40);
  return () => {
    clearInterval(timer);
    if (lastId) notePeerExit(lastId);
  };
}
