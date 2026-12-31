import fs from 'node:fs';
import path from 'node:path';
import { debugLog } from '../core/debug.ts';
import { archiveSettled, messageMarker, type Message, pendingMessages } from '../core/messages.ts';
import { mossRecord, mossRecordFile } from '../core/moss.ts';
import { peerDir, writeJsonAtomic } from '../core/paths.ts';
import {
  clearListener,
  focusSessionOwner,
  keepSessionName,
  nameSuffix,
  notePeerExit,
  registerListener,
  registerSession,
  registerStableName,
  sessionPeerId,
  sessionToken,
  slugify,
} from '../core/peers.ts';
import { noteOwnStart } from '../core/proc.ts';
import { type PeerStatus, writeStatus } from '../core/status.ts';
import { appendTranscript, clearHosted, writeHosted } from '../headless/peer.ts';
import type { BotView, Contact, ContactAsker, MossApi, OutsideRun, SessionView } from './api.ts';
import { mossTurn, senderLine } from './turn.ts';

/**
 * The half of the MOSS plugin that runs with MOSS. It keeps a telepathy peer for each bot and session that lives on
 * this device, hands their messages in with `conversation.send`, and answers whom they can write to.
 *
 * It runs in MOSS's plugin sandbox: it reads and writes `~/.telepathy` and nothing else of the person's, and starts no
 * program. Sending needs more (other agents' transcripts, their sockets, `ps`), so that part is `telepathy moss …`, run
 * by MOSS outside the sandbox (src/moss/cli.ts).
 */

/** A session nobody used for this long isn't listed, as with OpenCode's (core/peers.ts). A bot always is. */
const SESSION_ACTIVE_MS = 12 * 60 * 60_000;
const PUMP_MS = 500;
const SYNC_MS = 60_000;
/** MOSS waits 4 s for a list and 30 s for a send. */
const LIST_MS = 3_500;
const SEND_MS = 26_000;
const RETRY_MS = 2_000;

const ASLEEP: Record<'asleep' | 'paused', string> = {
  asleep: "its bot is asleep: MOSS can't reach the device that runs it",
  paused: 'its bot is paused in MOSS',
};

/** A bot or session living on this device, as telepathy lists it. */
interface Resident {
  session: string;
  peer: string;
  bot?: string;
  name: string;
  title?: string;
  status: PeerStatus;
  asleep?: string;
}

export const mossPeerId = (session: string) => sessionPeerId('moss', process.pid, session);

const failure = (err: unknown) => (err instanceof Error ? err.message : String(err));

const statusOf = (s: Pick<SessionView, 'status' | 'needsYou'>): PeerStatus =>
  s.needsYou && s.needsYou.cards + s.needsYou.questions > 0 ? 'waiting' : s.status === 'prompting' || s.status === 'starting' || s.status === 'cancelling' ? 'busy' : 'idle';

const ended = (s: SessionView) => s.status === 'stopped' || s.status === 'failed' || s.archived === true;

function residentBot(bot: BotView): Resident {
  return {
    session: bot.mainSession,
    peer: mossPeerId(bot.mainSession),
    bot: bot.id,
    name: slugify(bot.name) || slugify(bot.id),
    status: bot.state === 'thinking' ? 'busy' : 'idle',
    asleep: bot.state === 'asleep' || bot.state === 'paused' ? ASLEEP[bot.state] : undefined,
  };
}

function residentSession(s: SessionView): Resident {
  const base = slugify(s.repository?.split('/').pop() ?? '') || slugify(s.title ?? '') || 'session';
  return {
    session: s.id,
    peer: mossPeerId(s.id),
    name: `${base}-${nameSuffix('moss', sessionToken(s.id) ?? s.id)}`,
    title: s.title,
    status: statusOf(s),
  };
}

export class MossHost {
  readonly #api: MossApi;
  readonly #here: string;
  #residents = new Map<string, Resident>();
  #known = new Map<string, string>();
  #offs: (() => void)[] = [];
  #pump?: ReturnType<typeof setInterval>;
  #timers = new Set<ReturnType<typeof setTimeout>>();
  #delivering = new Set<string>();
  #done = new Set<string>();
  #retryAt = new Map<string, number>();
  #syncing?: Promise<void>;
  #again = false;
  #contacts?: Contact[];
  #stopped = false;

  constructor(api: MossApi) {
    this.#api = api;
    this.#here = api.plugin.computer;
  }

  async start(): Promise<void> {
    await this.#hello();
    if (this.#stopped) return;
    const soon = () => this.#later(200, () => void this.sync());
    this.#watch(() => this.#api.sessions.watch(soon));
    this.#watch(() => this.#api.bots.watch(soon, soon));
    await this.sync();
    if (this.#stopped) return;
    const slow = setInterval(() => void this.sync(), SYNC_MS);
    this.#offs.push(() => clearInterval(slow));
    this.#pump = setInterval(() => this.#tick(), PUMP_MS);
  }

  stop(): void {
    this.#stopped = true;
    clearInterval(this.#pump);
    for (const off of this.#offs.splice(0)) off();
    for (const timer of this.#timers) clearTimeout(timer);
    for (const r of this.#residents.values()) this.#leave(r.peer);
    this.#residents.clear();
  }

  #later(ms: number, run: () => void): void {
    const timer = setTimeout(() => {
      this.#timers.delete(timer);
      if (!this.#stopped) run();
    }, ms);
    this.#timers.add(timer);
  }

  #watch(open: () => () => void): void {
    try {
      this.#offs.push(open());
    } catch (err) {
      debugLog('moss', `a watch did not open: ${failure(err)}`); // the slow sync still notices changes
    }
  }

  /** The sandbox has no `ps`, so the program outside says when this process started: a reused pid is then no peer. */
  async #hello(): Promise<void> {
    try {
      const answer = await this.#run(['hello', '--pid', String(process.pid)], { timeoutMs: 10_000 });
      if (typeof answer.start === 'string') noteOwnStart(answer.start);
    } catch (err) {
      debugLog('moss', failure(err)); // receiving works without it; a send says what is wrong
    }
  }

  /** `telepathy moss <args>` outside MOSS's sandbox, which answers one JSON object. Throws a line a person can act on. */
  async #run(args: string[], opts: { input?: string; timeoutMs: number }): Promise<Record<string, unknown>> {
    let ran: OutsideRun;
    try {
      ran = await this.#api.outside.run('telepathy', ['moss', ...args], opts);
    } catch (err) {
      const why = failure(err);
      throw new Error(/isn't on your PATH/.test(why) ? 'the telepathy command is not installed on this device: npm install -g telepathy-cli' : why);
    }
    if (ran.timedOut) throw new Error('the telepathy command did not answer in time');
    const line = ran.stdout.trim().split('\n').pop() ?? '';
    try {
      const answer: unknown = JSON.parse(line);
      if (typeof answer === 'object' && answer !== null) return answer as Record<string, unknown>;
    } catch {
      // not an answer
    }
    if (/Unknown command "moss"/.test(ran.stderr)) throw new Error('the telepathy command on this device is too old for MOSS: npm install -g telepathy-cli@latest');
    throw new Error(`the telepathy command failed${ran.stderr.trim() ? `: ${ran.stderr.trim().split('\n').pop()?.slice(0, 200)}` : ''}`);
  }

  /** Brings the peers in line with the bots and sessions that live here now. A call during one runs it once more. */
  sync(): Promise<void> {
    if (this.#syncing) {
      this.#again = true;
      return this.#syncing;
    }
    this.#syncing = (async () => {
      do {
        this.#again = false;
        await this.#syncOnce();
      } while (this.#again && !this.#stopped);
    })().finally(() => (this.#syncing = undefined));
    return this.#syncing;
  }

  async #syncOnce(): Promise<void> {
    let bots: BotView[];
    let sessions: SessionView[];
    try {
      [bots, sessions] = await Promise.all([this.#api.bots.list(), this.#api.sessions.list()]);
    } catch (err) {
      debugLog('moss', `could not list: ${failure(err)}`); // MOSS may still be starting
      this.#later(RETRY_MS, () => void this.sync());
      return;
    }
    if (this.#stopped) return;
    const now = Date.now();
    const next = new Map<string, Resident>();
    for (const bot of bots) {
      const r = residentBot(bot);
      if (bot.computer !== this.#here) {
        fs.rmSync(mossRecordFile(r.peer), { force: true }); // it moved, perhaps while MOSS was off here
        continue;
      }
      // While no device can say where the bots run, each names itself. Only the one that had this bot keeps it, asleep.
      if (r.asleep && !mossRecord(r.peer)) continue;
      next.set(r.session, r);
    }
    for (const s of sessions) {
      if (s.computer !== this.#here || s.listed || ended(s)) continue;
      if (s.status === 'idle' && now - s.updatedAt > SESSION_ACTIVE_MS) continue;
      next.set(s.id, residentSession(s));
    }
    for (const [session, r] of this.#residents) if (!next.has(session)) this.#leave(r.peer);
    for (const r of next.values()) this.#join(r);
    this.#residents = next;
  }

  #join(r: Resident): void {
    const as = JSON.stringify([r.name, r.title, r.status, r.asleep]);
    if (this.#known.get(r.peer) === as && fs.existsSync(path.join(peerDir(r.peer), 'hosted.json'))) return;
    try {
      // A session keeps the name it first had. A bot goes by its own, also after it was renamed.
      if (!r.bot) keepSessionName('moss', r.session, r.name);
      registerSession('moss', process.pid, { sessionId: r.session, source: 'plugin' }, r.peer);
      focusSessionOwner(r.peer, process.pid);
      if (r.bot) registerStableName('moss', r.peer, r.name);
      writeJsonAtomic(mossRecordFile(r.peer), { ...(r.title ? { title: r.title } : {}), ...(r.asleep ? { asleep: r.asleep } : {}) });
      writeStatus(r.peer, r.status);
      registerListener('moss', process.pid, r.peer);
      writeHosted(r.peer);
      this.#known.set(r.peer, as);
    } catch (err) {
      debugLog('moss', `could not register ${r.peer}: ${failure(err)}`); // the next sync tries again
      this.#known.delete(r.peer);
    }
  }

  /** The session ended, moved to another device, or MOSS stops: a sender hears that it is offline. */
  #leave(peer: string): void {
    this.#known.delete(peer);
    clearHosted(peer);
    clearListener(peer);
    // A plugin that stops keeps the record: a bot that sleeps when it starts again is still this device's.
    if (!this.#stopped) fs.rmSync(mossRecordFile(peer), { force: true });
    try {
      notePeerExit(peer);
    } catch {
      // its folder is gone
    }
  }

  #tick(): void {
    for (const r of this.#residents.values()) {
      if (this.#delivering.has(r.peer)) continue;
      const waiting = pendingMessages(r.peer).filter((m) => !this.#done.has(m.id) && (this.#retryAt.get(m.id) ?? 0) <= Date.now());
      if (!waiting.length) continue;
      this.#delivering.add(r.peer);
      void this.#handIn(r, waiting).finally(() => this.#delivering.delete(r.peer));
    }
  }

  /** Whether it can be woken now. Asked before each message: MOSS would start a stopped session again for one. */
  async #awake(r: Resident): Promise<boolean> {
    if (r.bot) {
      const bot = await this.#api.bots.get(r.bot);
      return bot.computer === this.#here && bot.state !== 'asleep' && bot.state !== 'paused';
    }
    const s = await this.#api.sessions.get(r.session);
    return s.computer === this.#here && !ended(s);
  }

  async #handIn(r: Resident, messages: Message[]): Promise<void> {
    for (const msg of messages) {
      if (this.#stopped) return;
      try {
        if (!(await this.#awake(r))) return await this.sync();
        // Withdrawn or past its sender's deadline while this one waited its turn.
        if (!pendingMessages(r.peer).some((m) => m.id === msg.id)) continue;
        // Under one id MOSS takes a message once, however often it is sent, also after a restart.
        await this.#api.conversation.send(r.session, mossTurn(msg), { sender: senderLine(msg), id: msg.id });
      } catch (err) {
        debugLog('moss', `${msg.id} to ${r.peer} was not taken: ${failure(err)}`);
        this.#retryAt.set(msg.id, Date.now() + RETRY_MS);
        return await this.sync();
      }
      // MOSS has it in the session's log. This line is what the sender waits for.
      this.#done.add(msg.id);
      this.#retryAt.delete(msg.id);
      appendTranscript(r.peer, `${messageMarker(msg.id)} handed to MOSS`);
      archiveSettled(r.peer, msg.id);
    }
  }

  /** The peer a session speaks as: its own, or its bot's for a side thread, whose answers belong in the bot's conversation. */
  async #speaker(session: ContactAsker): Promise<string | undefined> {
    const find = () =>
      session.kind === 'side-thread' ? [...this.#residents.values()].find((r) => r.bot !== undefined && r.bot === session.bot) : this.#residents.get(session.id);
    if (!find()) await this.sync();
    return find()?.peer;
  }

  async list(): Promise<Contact[]> {
    const fresh = this.#run(['peers'], { timeoutMs: 20_000 }).then((answer) => (this.#contacts = Array.isArray(answer.contacts) ? (answer.contacts as Contact[]) : []));
    // A listing slower than MOSS waits still serves the next one.
    fresh.catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('telepathy is slow to list its sessions')), LIST_MS)));
    try {
      return await Promise.race([fresh, late]);
    } catch (err) {
      if (this.#contacts) return this.#contacts;
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async send(args: { session: ContactAsker; address: string; text: string }): Promise<{ refused: string } | { said: string }> {
    const until = Date.now() + SEND_MS;
    try {
      const as = await this.#speaker(args.session);
      if (!as) return { refused: "telepathy doesn't know this session yet; try again in a moment" };
      const answer = await this.#run(['send', '--as', as, '--to', args.address, '--until', String(until)], { input: args.text, timeoutMs: SEND_MS + 1_500 });
      return typeof answer.status === 'string' ? { said: answer.status } : { refused: typeof answer.error === 'string' ? answer.error : 'telepathy gave no reason' };
    } catch (err) {
      return { refused: failure(err) };
    }
  }
}

let host: MossHost | undefined;

export async function start(api: MossApi): Promise<void> {
  host?.stop();
  host = new MossHost(api);
  await host.start();
}

export function stop(): void {
  host?.stop();
  host = undefined;
}

/** The point `session.contacts`: the other agents, as rows of ListAgents and ListSessions, and where SendMessage goes. */
export const contacts = {
  list: async (): Promise<Contact[]> => (host ? await host.list() : []),
  send: async (args: { session: ContactAsker; address: string; text: string }) =>
    host ? await host.send(args) : { refused: 'telepathy is still starting' },
};
