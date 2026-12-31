import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { debugLog } from './debug.ts';
import { claimInbox, type Message } from './messages.ts';
import { mossRecord } from './moss.ts';
import { ensureDir, inboxDir, peerDir, readJson, stateDir, writeJsonAtomic } from './paths.ts';
import { clearListener, listenerPid, type Peer, registerListener, sessionToken } from './peers.ts';
import { isStillSameProcess, procStart } from './proc.ts';

/**
 * WorkBuddy (Tencent's desktop app) runs every task in one background process, and nothing outside can start a turn
 * in an idle one: MCP channel messages are dropped by its own MCP client, `asyncRewake` is not carried out, and app
 * links only open new tasks. A Stop hook that has not answered yet keeps the task waiting, though, and
 * `{"decision":"block"}` then starts a turn with the hook's text. So telepathy's Stop hook waits there for a message.
 * WorkBuddy runs the hook again after every turn, which makes the wait renew itself; the model does nothing for it.
 */

/** Tasks whose waiting `set_waiter` turned off. Outside the peer's folder, which goes away with the peer. */
const offFile = (sessionId: string) => path.join(stateDir(), 'waiter-off', `${sessionToken(sessionId) ?? 'none'}.json`);

/** On unless `set_waiter` turned it off for this task. */
export const waiterOn = (sessionId: string | undefined): boolean => !!sessionId && !fs.existsSync(offFile(sessionId));

export function setWaiter(sessionId: string, on: boolean): void {
  if (on) fs.rmSync(offFile(sessionId), { force: true });
  else writeJsonAtomic(offFile(sessionId), { at: new Date().toISOString() });
}

/** `~/.workbuddy-ai` (international) or `~/.workbuddy` (mainland): the app names it in every hook's environment. */
export function workbuddyConfigDir(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const named = env.WORKBUDDY_CONFIG_DIR || env.CODEBUDDY_CONFIG_DIR;
  if (named) return named;
  return ['.workbuddy-ai', '.workbuddy'].map((dir) => path.join(os.homedir(), dir)).find((dir) => fs.existsSync(dir));
}

/**
 * Whether the person sent something that is queued behind this turn. The app keeps a task's queued messages in
 * `user-display/<task>.json`. It is the app's own file, not an interface: when it can't be read the way it is known,
 * the answer is yes, because waiting on would leave what they typed stuck.
 */
export const queueReadable = (configDir: string): boolean => fs.existsSync(path.join(configDir, 'user-display'));

export function personIsWaiting(configDir: string, sessionId: string): boolean {
  const dir = path.join(configDir, 'user-display');
  if (!queueReadable(configDir)) return true;
  let text: string;
  try {
    text = fs.readFileSync(path.join(dir, `${sessionId}.json`), 'utf8');
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ENOENT'; // a task without the file has nothing queued
  }
  try {
    const record = JSON.parse(text) as { version?: unknown; snapshots?: { pending?: unknown }[] };
    return record.version !== 1 || !Array.isArray(record.snapshots) || record.snapshots.some((s) => !!s?.pending);
  } catch {
    return true;
  }
}

export type TaskKind = 'code' | 'work' | 'scheduled';

/**
 * What kind of task this is, from the app's own task list, because its hooks don't say. Only a Code task somebody opened
 * waits: a scheduled run has to end to hand over its result, and Work mode is for documents, not for coding agents.
 * Undefined when the list can't be read, which is treated as a Code task.
 */
export function taskKind(configDir: string, sessionId: string): TaskKind | undefined {
  const db = path.join(configDir, 'workbuddy.db');
  if (!/^[0-9a-f-]{36}$/i.test(sessionId) || !fs.existsSync(db)) return undefined;
  try {
    const row = execFileSync(
      'sqlite3',
      ['-readonly', db, `select coalesce(is_background_automation, 0), addon_selection from sessions where id = '${sessionId}'`],
      { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();
    if (!row) return undefined;
    if (row.startsWith('1|')) return 'scheduled';
    return /"welcomeMode"\s*:\s*"work(ing)?"/.test(row) ? 'work' : 'code';
  } catch {
    return undefined;
  }
}

/** Why an idle task has nothing waiting in it, for whoever tries to reach it. */
export type NotWaiting = 'off' | 'stopped' | 'work' | 'scheduled' | 'unreadable';
const notWaitingFile = (id: string) => path.join(peerDir(id), 'not-waiting.json');
export const noteNotWaiting = (id: string, why: NotWaiting): void => writeJsonAtomic(notWaitingFile(id), { why });

const NOT_WAITING: Record<NotWaiting, string> = {
  off: 'waiting for messages is turned off in that task (set_waiter)',
  stopped: "its turn was stopped or its task closed, so nothing waits there until its user's next prompt",
  work: 'it is a Work task, and only Code tasks wait for messages',
  scheduled: 'it is a scheduled task, which ends when its run is done',
  unreadable: "this WorkBuddy version keeps what its user types somewhere else, so telepathy doesn't wait there",
};

/** What is written to a file from now on, piece by piece. A file that is missing or was replaced reads as empty. */
export function appendedText(file: string | undefined): () => string {
  const size = () => (file ? (fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0) : 0);
  let at = size();
  return () => {
    const end = size();
    const from = end < at ? 0 : at;
    at = end;
    if (!file || end <= from) return '';
    let fd: number | undefined;
    try {
      fd = fs.openSync(file, 'r');
      const bytes = Buffer.alloc(Math.min(end - from, 1024 * 1024));
      fs.readSync(fd, bytes, 0, bytes.length, end - bytes.length);
      return bytes.toString('utf8');
    } catch {
      return '';
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  };
}

/** How a wait ended. `stopped`: the stop button, the task closing, or the app ending the hook. */
export type WaitEnd = { kind: 'messages'; messages: Message[] } | { kind: 'person' | 'off' | 'replaced' | 'app-gone' | 'stopped' };

export interface Wait {
  id: string;
  sessionId: string;
  agentPid: number;
  configDir: string;
  transcript?: string;
  /** Runs once senders can see that something is listening. */
  onIdle: () => void;
}

/** Holds the turn's end until a message arrives. */
export function waitForMessage({ id, sessionId, agentPid, configDir, transcript, onIdle }: Wait): Promise<WaitEnd> {
  const started = procStart(agentPid);
  // The stop button doesn't signal the hook. The app gives it ten seconds and then drops its answer, so a message
  // handed over by then would be lost. The app logs the press at once, and the transcript has it when the turn is over.
  const newLog = appendedText(path.join(configDir, 'logs', 'daemon.log'));
  const newTranscript = appendedText(transcript);
  const pressedStop = () =>
    newLog().split('\n').some((line) => line.includes('conversations:cancelByUser') && line.includes(sessionId)) ||
    newTranscript().includes('"acp-terminal-state"');
  registerListener('workbuddy', agentPid, id);
  onIdle();
  debugLog('hook', `${id} waits for a message`);
  return new Promise((resolve) => {
    const watchers: fs.FSWatcher[] = [];
    let ended = false;
    const end = (result: WaitEnd) => {
      if (ended) return;
      ended = true;
      clearInterval(poll);
      for (const watcher of watchers) watcher.close();
      for (const signal of signals) process.off(signal, stopped);
      clearListener(id);
      debugLog('hook', `${id} stopped waiting: ${result.kind}`);
      resolve(result);
    };
    const look = () => {
      if (ended) return;
      if (pressedStop()) return end({ kind: 'stopped' });
      // Typed text first: the messages then go into the turn it starts, through the prompt hook.
      if (personIsWaiting(configDir, sessionId)) return end({ kind: 'person' });
      const messages = claimInbox(id);
      if (messages.length) end({ kind: 'messages', messages });
    };
    const stopped = () => end({ kind: 'stopped' });
    const signals = ['SIGTERM', 'SIGINT', 'SIGHUP'] as const;
    for (const signal of signals) process.on(signal, stopped);
    for (const dir of [ensureDir(inboxDir(id)), path.join(configDir, 'user-display')]) {
      try {
        const watcher = fs.watch(dir, look);
        watcher.on('error', () => watcher.close());
        watchers.push(watcher);
      } catch {
        // the interval below still looks
      }
    }
    // fs.watch can miss events. This is also what notices the app quitting and `set_waiter` from elsewhere.
    const poll = setInterval(() => {
      if (!isStillSameProcess(agentPid, started)) return end({ kind: 'app-gone' });
      if (listenerPid(id) !== process.pid) return end({ kind: 'replaced' });
      if (!waiterOn(sessionId)) return end({ kind: 'off' });
      look();
    }, 1000);
    look();
  });
}

/**
 * Why a message to this task could not arrive now, or undefined when it can: it is working (the next tool call hands
 * it over), or its hook is waiting. Said at once, rather than after the confirm window.
 */
export function cannotWake(peer: Peer): string | undefined {
  if (peer.agent === 'moss') return mossRecord(peer.id)?.asleep;
  if (peer.agent !== 'workbuddy' || peer.hasListener || fs.existsSync(path.join(peerDir(peer.id), 'hosted.json'))) return undefined;
  if (readJson<{ status?: string }>(path.join(peerDir(peer.id), 'status.json'))?.status !== 'idle') return undefined;
  const why = waiterOn(peer.sessionId) ? readJson<{ why?: NotWaiting }>(notWaitingFile(peer.id))?.why : 'off';
  return NOT_WAITING[why ?? 'stopped'] ?? NOT_WAITING.stopped;
}
