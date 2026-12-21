import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { binPath } from '../cli/harnesses.ts';
import { type Agent, withoutSessionMarkers } from '../core/agents.ts';
import { withCodex } from '../core/codex-hooks.ts';
import { codexThreadLoaded } from '../core/codex-threads.ts';
import { outsideIsolatedHome } from '../core/installs.ts';
import { configuredEnv, ensureDir, readJson, stateDir } from '../core/paths.ts';
import { sandboxSpawnBlock } from '../core/sandbox-launch.ts';

export interface NativeSession {
  harness: Agent;
  sessionId: string;
  cwd: string;
}

export type HistoryAction = 'organize' | 'archive' | 'restore';
export type HistoryResult = {
  status: 'planned' | 'changed' | 'unchanged' | 'skipped' | 'unsupported' | 'failed';
  detail: string;
};

export interface HistoryRequest {
  action: HistoryAction;
  apply: boolean;
  /** A native session opened since the host stopped takes precedence over the host's older timestamp. */
  cutoff?: number;
  /** Recheck ownership and liveness immediately before a change. */
  valid?: () => boolean;
  /** Persist recovery information before a native archive operation can take effect. */
  beforeArchive?: () => void;
}

const skipped = (detail: string): HistoryResult => ({ status: 'skipped', detail });
const unavailable = (detail: string): HistoryResult => ({ status: 'unsupported', detail });
const same = (detail: string): HistoryResult => ({ status: 'unchanged', detail });
const planned = (detail: string): HistoryResult => ({ status: 'planned', detail });
const changed = (detail: string): HistoryResult => ({ status: 'changed', detail });
const failed = (detail: string): HistoryResult => ({ status: 'failed', detail });
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function organizeHistory(): boolean {
  const value = configuredEnv('TELEPATHY_ORGANIZE_HISTORY');
  if (value) return !/^(?:off|0|false|no)$/i.test(value);
  return readJson<{ organizeHistory?: boolean }>(path.join(stateDir(), 'config.json'))?.organizeHistory !== false;
}

function allowed(request: HistoryRequest, updated: number) {
  if (request.cutoff !== undefined && (!Number.isFinite(updated) || updated <= 0 || updated >= request.cutoff)) {
    return skipped('Native history has newer or unknown activity.');
  }
  if (request.valid && !request.valid()) return skipped('Session ownership or activity changed.');
}

const real = (dir: string) => {
  try { return fs.realpathSync(dir); } catch { return path.resolve(dir); }
};
const sameFolder = (actual: unknown, expected: string) =>
  typeof actual === 'string' && path.isAbsolute(actual) && real(actual) === real(expected);

interface CodexThread {
  id: string;
  originator?: string;
  path?: string;
  cwd?: string;
  section?: { id: string; name: string };
  status?: { type: string };
  updatedAt?: number;
  recencyAt?: number;
  parentThreadId?: string;
  attachedToThreadId?: string;
}
type Rpc = { request(method: string, params: unknown): Promise<unknown> };

/** Several controllers can launch their first child simultaneously. Create one shared section. */
async function codexSection(rpc: Rpc): Promise<string> {
  const lock = path.join(ensureDir(stateDir()), 'history-section.lock');
  const deadline = Date.now() + 3000;
  while (true) {
    try {
      fs.mkdirSync(lock, { mode: 0o700 });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || Date.now() >= deadline) throw e;
      const age = Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
      if (age > 60_000) fs.rmdirSync(lock);
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
  }
  try {
    let cursor: string | null = null;
    do {
      const result = await rpc.request('threadSection/list', { cursor, limit: 100 }) as {
        data: { id: string; name: string }[]; nextCursor?: string;
      };
      const existing = result.data.find((section) => section.name === 'Telepathy');
      if (existing) return existing.id;
      cursor = result.nextCursor ?? null;
    } while (cursor);
    const created = await rpc.request('threadSection/create', { name: 'Telepathy' }) as { section: { id: string } };
    return created.section.id;
  } finally { fs.rmdirSync(lock); }
}

async function codexHistory(target: NativeSession, req: HistoryRequest): Promise<HistoryResult> {
  const home = configuredEnv('CODEX_HOME') || path.join(os.homedir(), '.codex');
  const sqlite = configuredEnv('CODEX_SQLITE_HOME');
  if (!uuid.test(target.sessionId) || outsideIsolatedHome(home) || (sqlite && outsideIsolatedHome(sqlite)) ||
      sandboxSpawnBlock('codex') || !binPath('codex')) return unavailable('No in-scope Codex app server.');
  const threadId = target.sessionId;
  return withCodex(async (rpc) => {
    const read = async () => (await rpc.request('thread/read', { threadId, includeTurns: false }) as { thread?: CodexThread }).thread;
    const thread = await read();
    if (!thread || thread.id !== threadId || thread.originator !== 'telepathy' || !sameFolder(thread.cwd, target.cwd) ||
        thread.attachedToThreadId || thread.parentThreadId) return skipped('Cannot verify a Telepathy-created root thread.');
    if (thread.section && thread.section.name !== 'Telepathy' && req.action !== 'restore') return skipped('Already in a user-selected section.');
    if (!thread.path) return skipped('The thread has no stored rollout yet.');
    const archived = path.basename(path.dirname(thread.path)) === 'archived_sessions';
    const updated = Math.max(thread.updatedAt ?? 0, thread.recencyAt ?? 0) * 1000;
    const why = allowed(req, updated);
    if (why) return why;
    if (req.action === 'restore') {
      if (!archived) return same('Already active.');
      if (!req.apply) return planned('Restore the Codex thread.');
      const restored = await rpc.request('thread/unarchive', { threadId }) as { thread?: CodexThread };
      return restored.thread?.id === threadId ? changed('Restored the Codex thread.') : failed('Codex did not confirm restoration.');
    }
    if (archived) return same('Already archived in Codex.');
    if (req.action === 'organize') {
      if (thread.section) return same('Already in the Telepathy section.');
      if (!req.apply) return planned('Move into the Telepathy sidebar section.');
      const sectionId = await codexSection(rpc);
      const latest = await read();
      if (!sectionId || !latest || latest.id !== threadId || latest.section || latest.originator !== 'telepathy' ||
          !sameFolder(latest.cwd, target.cwd) || req.valid?.() === false) return skipped('The session changed before the move.');
      await rpc.request('thread/section/move', { threadId, sectionId });
      return (await read())?.section?.id === sectionId ? changed('Moved into the Telepathy sidebar section.') : failed('Codex did not confirm the section.');
    }
    // Codex archive closes a loaded thread and can also archive its descendants. Never use it to hide a live
    // worker or affect a conversation not specifically named by our own records.
    const unloaded = () => codexThreadLoaded(home, threadId) === false;
    if (thread.status?.type !== 'notLoaded' || !unloaded()) return skipped('Codex may still have the thread open.');
    const children = await rpc.request('thread/list', { ancestorThreadId: threadId, modelProviders: [], sourceKinds: ['subAgent', 'subAgentThreadSpawn', 'subAgentOther', 'subAgentReview', 'subAgentCompact', 'cli', 'vscode', 'exec', 'appServer', 'unknown'], limit: 1 }) as { data?: unknown[] };
    if (children.data?.length !== 0) return skipped('Codex may also archive descendant threads.');
    if (!req.apply) return planned('Archive the inactive Codex thread.');
    const latest = await read();
    if (!latest || latest.id !== threadId || latest.status?.type !== 'notLoaded' || latest.updatedAt !== thread.updatedAt ||
        latest.recencyAt !== thread.recencyAt || !unloaded() || req.valid?.() === false) return skipped('Codex activity changed.');
    req.beforeArchive?.();
    await rpc.request('thread/archive', { threadId });
    return changed('Archived in Codex.');
  }, undefined, 5000);
}

interface ClaudeSdk {
  getSessionInfo(id: string, options: { dir: string }): Promise<{ sessionId: string; lastModified: number; archived?: boolean } | undefined>;
  archiveSession(id: string, options: { dir: string }): Promise<void>;
  unarchiveSession(id: string, options: { dir: string }): Promise<void>;
}

/** Resolve the SDK bundled with the installed adapter. Never import code from a session's working folder. */
async function claudeHistory(target: NativeSession, req: HistoryRequest): Promise<HistoryResult> {
  const home = configuredEnv('CLAUDE_CONFIG_DIR') || path.join(os.homedir(), '.claude');
  const bin = binPath('claude-agent-acp');
  if (!uuid.test(target.sessionId) || !bin || sandboxSpawnBlock(bin) || outsideIsolatedHome(home)) return unavailable('No in-scope Claude SDK.');
  const pkg = path.dirname(path.dirname(bin));
  if (readJson<{ name: string }>(path.join(pkg, 'package.json'))?.name !== '@agentclientprotocol/claude-agent-acp') {
    return unavailable('Cannot locate the Claude adapter package.');
  }
  const file = path.join(pkg, 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'sdk.mjs');
  if (!fs.existsSync(file) || sandboxSpawnBlock(file)) return unavailable('The installed adapter has no local Claude Agent SDK.');
  const sdk = await import(pathToFileURL(file).href) as ClaudeSdk;
  if (!sdk.archiveSession || !sdk.unarchiveSession || !sdk.getSessionInfo) return unavailable('This Claude SDK lacks reversible archiving.');
  const dir = real(target.cwd);
  const read = () => sdk.getSessionInfo(target.sessionId, { dir });
  const session = await read();
  if (session?.sessionId !== target.sessionId) return skipped('Claude has no matching session in this folder.');
  const why = allowed(req, session.lastModified);
  if (why) return why;
  const archive = req.action !== 'restore';
  if (!!session.archived === archive) return same(archive ? 'Already archived in Claude.' : 'Already active.');
  if (!req.apply) return planned(archive ? 'Archive in Claude.' : 'Restore in Claude.');
  if (archive) req.beforeArchive?.();
  if (archive) await sdk.archiveSession(target.sessionId, { dir });
  else await sdk.unarchiveSession(target.sessionId, { dir });
  const result = await read();
  return result && !!result.archived === archive ? changed(archive ? 'Archived in Claude.' : 'Restored in Claude.') : failed('Claude did not confirm the update.');
}

interface OpenCodeSession {
  id: string;
  parentID?: string;
  location?: { directory: string };
  time?: { archived?: number; created?: number; updated?: number; busy?: number; idle?: number; viewed?: number };
}

const execFileAsync = promisify(execFile);
async function openCodeHistory(target: NativeSession, req: HistoryRequest): Promise<HistoryResult> {
  const data = configuredEnv('XDG_DATA_HOME') || path.join(os.homedir(), '.local', 'share');
  const db = configuredEnv('OPENCODE_DB') || path.join(data, 'opencode', 'opencode.db');
  const bin = binPath('opencode');
  if (!/^ses_[A-Za-z0-9_-]+$/.test(target.sessionId) || !bin || sandboxSpawnBlock(bin) || outsideIsolatedHome(db)) {
    return unavailable('No in-scope OpenCode service.');
  }
  const api = async (archive?: boolean): Promise<OpenCodeSession | undefined> => {
    // V2's shared service can be busy with the user's active sessions. A short-lived standalone
    // service uses the same local database and the supported API, without taking over that service.
    const args = ['--standalone', 'api', archive === undefined ? 'GET' : 'PATCH', `/api/session/${target.sessionId}`];
    if (archive !== undefined) args.push('--data', JSON.stringify({ archived: archive }));
    const { stdout } = await execFileAsync(bin, args, {
      cwd: os.homedir(), env: { ...withoutSessionMarkers(process.env), TELEPATHY_DISABLED: '1', TELEPATHY_AUTO_UPDATE: '0' },
      timeout: 5000, maxBuffer: 1024 * 1024,
    });
    if (archive === undefined) return JSON.parse(stdout).data;
  };
  const entry = await api();
  if (!entry || entry.id !== target.sessionId || entry.parentID || !sameFolder(entry.location?.directory, target.cwd)) {
    return skipped('No matching OpenCode session in this folder.');
  }
  const time = entry.time;
  const why = allowed(req, Math.max(time?.updated ?? 0, time?.viewed ?? 0, time?.busy ?? 0, time?.idle ?? 0));
  if (why) return why;
  if (req.valid && (time?.busy ?? 0) > (time?.idle ?? 0)) return skipped('OpenCode reports a running turn.');
  const archive = req.action !== 'restore';
  if (!!time?.archived === archive) return same(archive ? 'Already archived in OpenCode.' : 'Already active.');
  if (!req.apply) return planned(archive ? 'Archive in OpenCode.' : 'Restore in OpenCode.');
  if (archive) req.beforeArchive?.();
  await api(archive);
  const result = await api();
  return result && !!result.time?.archived === archive ? changed(archive ? 'Archived in OpenCode.' : 'Restored in OpenCode.') : failed('OpenCode did not confirm the update.');
}

/** No database edits or credential copies. Only named sessions, through native history operations. */
export async function nativeHistory(target: NativeSession, request: HistoryRequest): Promise<HistoryResult> {
  try {
    if (target.harness === 'codex') return await codexHistory(target, request);
    if (target.harness === 'claude') return await claudeHistory(target, request);
    if (target.harness === 'opencode') return await openCodeHistory(target, request);
    return unavailable(`No verified history operation for ${target.harness}.`);
  } catch {
    // Adapter stderr can contain private paths or credentials.
    return failed(`${target.harness} could not confirm this history operation.`);
  }
}

/** A session/new belongs to Telepathy. A session/load can be a user's own conversation. Never adopt it. */
export function organizeNewSession(target: NativeSession, trace?: (message: string) => void) {
  if (!organizeHistory() || !['claude', 'codex', 'opencode'].includes(target.harness)) return;
  let handled = false;
  let running: Promise<void> | undefined;
  let turn = 0;
  let lastAttempt = -1;
  const organize = () => {
    if (handled || running || lastAttempt === turn) return;
    lastAttempt = turn;
    running = nativeHistory(target, { action: 'organize', apply: true }).then((result) => {
      // A Claude prompt can clear its native archive mark. Check it again after each turn.
      if (result.status === 'unsupported' || (target.harness !== 'claude' && ['changed', 'unchanged'].includes(result.status))) handled = true;
      if (result.status === 'failed' || result.status === 'unsupported') trace?.(`telepathy history: ${result.detail}\n`);
    }).finally(() => {
      running = undefined;
      if (lastAttempt < turn) organize();
    });
  };
  if (target.harness === 'opencode') organize();
  return {
    activity() {
      if (target.harness === 'codex') organize();
    },
    end() {
      turn++;
      organize();
    },
    async flush() {
      while (running) await running;
    },
  };
}
