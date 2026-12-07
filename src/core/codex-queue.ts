import { execFile, spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { promisify } from 'node:util';
import { withCodexDaemon } from './codex-daemon.ts';
import { debugLog } from './debug.ts';
import { configuredEnv } from './paths.ts';
import { outsideIsolatedHome } from './installs.ts';
import { inTestSandbox, resolveOnPath, sandboxAllowsExecutable } from './sandbox-launch.ts';
import { archivePending, type Message, pendingMessages } from './messages.ts';
import { VERSION } from './version.ts';

const execFileAsync = promisify(execFile);

export function codexCandidateBins(): string[] {
  const configured = process.env.TELEPATHY_CODEX_BIN;
  if (configured) return [configured];
  // A test sandbox must not fall through to the machine install. Those absolute paths ignore PATH.
  if (inTestSandbox()) return ['codex'];
  // MCP servers and hooks may run with a minimal PATH, so also try the usual install locations.
  return ['codex', '/opt/homebrew/bin/codex', '/usr/local/bin/codex', path.join(os.homedir(), '.local', 'bin', 'codex')];
}

/** A sandbox with no in-sandbox CODEX_HOME would make Codex write the real `~/.codex`. */
function sandboxCodexHomeBlock(codexHome: string | undefined): string | undefined {
  if (!inTestSandbox()) return undefined;
  const home = codexHome || configuredEnv('CODEX_HOME');
  if (!home || outsideIsolatedHome(home)) return `refusing to launch codex outside the test sandbox (${home ?? 'CODEX_HOME unset'})`;
  return undefined;
}

function sandboxBinaryBlock(bin: string): string | undefined {
  if (!inTestSandbox()) return undefined;
  const resolved = resolveOnPath(bin);
  if (!resolved || sandboxAllowsExecutable(resolved)) return undefined;
  return `refusing to run ${resolved} from a test sandbox`;
}

const codexEnv = (codexHome: string | undefined) => ({ ...process.env, ...(codexHome ? { CODEX_HOME: codexHome } : {}) });

/**
 * Hands the text to Codex's own queue (`codex queue`), which starts a turn in the live session. Returns the
 * queued item's id, which `codex queue` prints, when it can be read.
 */
export async function queueIntoCodex(threadId: string, text: string, codexHome: string | undefined): Promise<string | undefined> {
  const blocked = sandboxCodexHomeBlock(codexHome);
  if (blocked) throw new Error(blocked);
  const args = ['queue', `--thread=${threadId}`, `--message=${text}`];
  let lastError: unknown;
  for (const bin of codexCandidateBins()) {
    const binary = sandboxBinaryBlock(bin);
    if (binary) throw new Error(binary);
    try {
      const { stdout } = await execFileAsync(bin, args, { env: codexEnv(codexHome), timeout: 30_000, maxBuffer: 1024 * 1024 });
      return /Queued message (\S+) for thread/.exec(stdout)?.[1];
    } catch (err) {
      lastError = err;
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') break;
    }
  }
  const e = lastError as NodeJS.ErrnoException & { stderr?: string };
  if (e?.code === 'ENOENT') {
    throw new Error('The codex CLI was not found on PATH; set TELEPATHY_CODEX_BIN to its path.');
  }
  throw new Error(`codex queue failed: ${(e?.stderr || e?.message || String(e)).trim()}`);
}

/**
 * Removes items from a thread's queue through the Codex app server (`thread/queue/delete`, an experimental
 * method), so a message the session already read with read_messages doesn't come back as a turn. The running
 * session sees the change like any other queue edit. Returns, per id, whether it was still queued: false means
 * Codex already started a turn with it. Undefined when the app server couldn't be asked.
 */
export async function deleteFromCodexQueue(
  threadId: string,
  queueIds: string[],
  codexHome: string | undefined,
  timeoutMs = 10_000,
): Promise<Map<string, boolean> | undefined> {
  if (!queueIds.length) return new Map();
  if (sandboxCodexHomeBlock(codexHome)) return undefined;
  for (const bin of codexCandidateBins()) {
    if (sandboxBinaryBlock(bin)) return undefined;
    try {
      return await appServerDeletes(bin, threadId, queueIds, codexHome, timeoutMs);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return undefined;
    }
  }
  return undefined;
}

function appServerDeletes(
  bin: string,
  threadId: string,
  queueIds: string[],
  codexHome: string | undefined,
  timeoutMs: number,
): Promise<Map<string, boolean>> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ['app-server'], { env: codexEnv(codexHome), stdio: ['pipe', 'pipe', 'ignore'] });
    const results = new Map<string, boolean>();
    const finish = (err?: Error) => {
      clearTimeout(timer);
      child.kill();
      if (err) reject(err);
      else resolve(results);
    };
    const timer = setTimeout(() => finish(new Error('codex app-server timed out')), timeoutMs);
    child.on('error', (err) => finish(err));
    const send = (msg: object) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');

    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      let msg: { id?: number; result?: { deleted?: boolean }; error?: { message?: string } };
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (msg.id === 0) {
        if (msg.error) return finish(new Error(msg.error.message ?? 'initialize failed'));
        send({ method: 'initialized' });
        queueIds.forEach((queuedSubmissionId, i) =>
          send({ id: i + 1, method: 'thread/queue/delete', params: { threadId, queuedSubmissionId } }),
        );
      } else if (typeof msg.id === 'number' && msg.id >= 1 && msg.id <= queueIds.length) {
        if (msg.error) return finish(new Error(msg.error.message ?? 'thread/queue/delete failed'));
        results.set(queueIds[msg.id - 1], msg.result?.deleted === true);
        if (results.size === queueIds.length) finish();
      }
    });
    send({
      id: 0,
      method: 'initialize',
      params: { clientInfo: { name: 'telepathy', version: VERSION }, capabilities: { experimentalApi: true } },
    });
  });
}

/**
 * Before read_messages in a Codex session: takes the unread messages back out of Codex's queue, so each
 * reaches the model once. A message whose queue item is gone was already delivered as a turn, so it's archived
 * instead of shown again. If the app server can't be asked, nothing changes and the queue delivers them too.
 * Each message names the thread it was queued on, which is this session's unless it came from before a restart.
 */
export async function withdrawFromCodexQueue(selfId: string, threadId: string, codexHome: string | undefined): Promise<void> {
  const byThread = new Map<string, Message[]>();
  for (const msg of pendingMessages(selfId)) {
    if (!msg.codexQueueId) continue;
    const thread = msg.codexThreadId ?? threadId;
    byThread.set(thread, [...(byThread.get(thread) ?? []), msg]);
  }
  for (const [thread, queued] of byThread) {
    const results = await deleteFromCodexQueue(
      thread,
      queued.map((m) => m.codexQueueId as string),
      codexHome,
    );
    if (!results) {
      debugLog('codex-queue', `couldn't reach codex app-server; ${queued.length} message(s) stay queued as well`);
      continue;
    }
    for (const msg of queued) {
      if (results.get(msg.codexQueueId as string) === false) archivePending(selfId, msg.id);
    }
  }
}

/**
 * Puts the text into a turn that is running in Codex's shared background server (the app-server daemon a
 * terminal `codex` connects to), with `turn/steer`. The model reads it after its current step.
 * Throws why it could not: no daemon, a session run with `--no-daemon` ("thread not found"), the turn over.
 */
export async function steerIntoCodex(
  threadId: string,
  turnId: string,
  text: string,
  codexHome: string | undefined,
  timeoutMs = 8_000,
): Promise<void> {
  const blocked = sandboxCodexHomeBlock(codexHome);
  if (blocked) throw new Error(blocked);
  let lastError: unknown;
  for (const bin of codexCandidateBins()) {
    const binary = sandboxBinaryBlock(bin);
    if (binary) throw new Error(binary);
    try {
      await withCodexDaemon(bin, codexEnv(codexHome), timeoutMs, (rpc) =>
        rpc.request('turn/steer', { threadId, expectedTurnId: turnId, input: [{ type: 'text', text, text_elements: [] }] }),
      );
      return;
    } catch (err) {
      lastError = err;
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') break;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
