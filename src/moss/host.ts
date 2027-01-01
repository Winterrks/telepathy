import fs from 'node:fs';
import path from 'node:path';
import { debugLog } from '../core/debug.ts';
import { archiveSettled, messageMarker, type Message, pendingMessages, refuseMessage } from '../core/messages.ts';
import { type MossEngine, mossEngineFile, type MossRecord, mossRecord, mossRecordFile } from '../core/moss.ts';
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
  renameSession,
  sessionPeerId,
  sessionToken,
  slugify,
  untitledMoss,
} from '../core/peers.ts';
import { noteOwnStart } from '../core/proc.ts';
import { type PeerStatus, writeStatus } from '../core/status.ts';
import { appendTranscript, clearHosted, writeHosted } from '../headless/peer.ts';
import type { Contact, ContactAsker, MossApi, OutsideRun, SessionKind, SessionName } from './api.ts';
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
/** How much older a kept time of use may be than the real one. */
const USED_STEP_MS = 10 * 60_000;
const PUMP_MS = 500;
const SYNC_MS = 5_000;
/** MOSS waits 4 s for a list and 120 s for a send, which leaves telepathy its usual 110. */
const LIST_MS = 3_500;
const SEND_MS = 110_000;
const RETRY_MS = 2_000;

/** What `conversation.send` answers when asking again changes nothing. Anything else may pass, so it is tried again. */
const REFUSED = new Set(['refused', 'not_found', 'invalid', 'computer_offline', 'bot_asleep']);

/** A bot or session living on this device, as telepathy lists it. */
interface Resident {
  session: string;
  peer: string;
  kind: SessionKind;
  bot?: string;
  name: string;
  title?: string;
  status: PeerStatus;
}

export const mossPeerId = (session: string) => sessionPeerId('moss', process.pid, session);

const failure = (err: unknown) => (err instanceof Error ? err.message : String(err));
const codeOf = (err: unknown) => String((err as { code?: unknown } | undefined)?.code);

/** Why MOSS didn't take a message, as its sender reads it. */
const refusal = (err: unknown) =>
  codeOf(err) === 'bot_asleep'
    ? "its bot is paused or asleep: MOSS can't reach a device that runs it"
    : failure(err).replace(/\s+/g, ' ').trim().replace(/\.$/, '').slice(0, 300);

function residentOf(s: SessionName): Resident {
  const slug = slugify(s.name ?? '');
  const bot = s.kind === 'bot';
  const key = sessionToken(s.id) ?? s.id;
  return {
    session: s.id,
    peer: mossPeerId(s.id),
    kind: s.kind,
    bot: s.bot,
    name: bot ? slug || slugify(s.id) : slug ? `${slug}-${nameSuffix('moss', key)}` : untitledMoss(key),
    title: bot ? undefined : s.name,
    status: s.state === 'working' ? 'busy' : 'idle',
  };
}

export class MossHost {
  readonly #api: MossApi;
  #residents = new Map<string, Resident>();
  #known = new Map<string, string>();
  /** When a session was last in use, as far as telepathy saw. */
  #used = new Map<string, number>();
  /** Sessions that wrote through telepathy: a routine's run is listed only then. */
  #spoke = new Set<string>();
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
  }

  async start(): Promise<void> {
    await this.#hello();
    if (this.#stopped) return;
    try {
      const off = this.#api.sessions.watchNames(({ event, session }) => {
        if (event === 'began') this.#used.set(session.id, Date.now());
        void this.sync();
      });
      this.#offs.push(off);
    } catch (err) {
      debugLog('moss', `the watch did not open: ${failure(err)}`); // the regular sync still notices changes
    }
    await this.sync();
    if (this.#stopped) return;
    const regular = setInterval(() => void this.sync(), SYNC_MS);
    this.#offs.push(() => clearInterval(regular));
    this.#pump = setInterval(() => this.#tick(), PUMP_MS);
  }

  stop(): void {
    this.#stopped = true;
    clearInterval(this.#pump);
    for (const off of this.#offs.splice(0)) off();
    for (const timer of this.#timers) clearTimeout(timer);
    for (const r of this.#residents.values()) this.#leave(r.peer);
    this.#residents.clear();
    fs.rmSync(mossEngineFile(), { force: true });
  }

  #later(ms: number, run: () => void): void {
    const timer = setTimeout(() => {
      this.#timers.delete(timer);
      if (!this.#stopped) run();
    }, ms);
    this.#timers.add(timer);
  }

  /**
   * The sandbox has no `ps`, so the program outside says when this process started: a reused pid is then no peer. It
   * names MOSS's engine too, by which an agent MOSS runs knows that it has its name already (core/moss.ts).
   */
  async #hello(): Promise<void> {
    try {
      const answer = await this.#run(['hello', '--pid', String(process.pid)], { timeoutMs: 10_000 });
      if (typeof answer.start === 'string') noteOwnStart(answer.start);
      if (typeof (answer.engine as MossEngine | undefined)?.pid === 'number') writeJsonAtomic(mossEngineFile(), answer.engine);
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
    let names: SessionName[];
    try {
      names = await this.#api.sessions.names();
    } catch (err) {
      debugLog('moss', `could not list: ${failure(err)}`); // MOSS may still be starting
      this.#later(RETRY_MS, () => void this.sync());
      return;
    }
    if (this.#stopped) return;
    const next = new Map<string, Resident>();
    for (const s of names) if (s.state !== 'ended' && this.#inUse(s)) next.set(s.id, residentOf(s));
    for (const [session, r] of this.#residents) if (!next.has(session)) this.#leave(r.peer);
    for (const r of next.values()) this.#join(r);
    this.#residents = next;
  }

  /** By when MOSS says it was last used, where it does, or telepathy saw it used itself, also before MOSS's last start. */
  #inUse(s: SessionName): boolean {
    if (s.state === 'working') this.#used.set(s.id, Date.now());
    if (s.kind === 'bot') return true;
    if (s.kind === 'side-thread') return this.#spoke.has(s.id);
    const used = Math.max(s.usedAt ?? 0, this.#used.get(s.id) ?? (Date.parse(mossRecord(mossPeerId(s.id))?.usedAt ?? '') || 0));
    return Date.now() - used < SESSION_ACTIVE_MS;
  }

  #join(r: Resident): void {
    const old = mossRecord(r.peer);
    const used = this.#used.get(r.session);
    const keepUse = used !== undefined && used - (Date.parse(old?.usedAt ?? '') || 0) > USED_STEP_MS;
    const as = JSON.stringify([r.name, r.title, r.status]);
    if (!keepUse && old && this.#known.get(r.peer) === as && fs.existsSync(path.join(peerDir(r.peer), 'hosted.json'))) return;
    try {
      // A session keeps the name its first title gave it. A bot goes by its own, also after it was renamed.
      if (r.kind !== 'bot' && keepSessionName('moss', r.session, r.name) === untitledMoss(sessionToken(r.session) ?? r.session)) renameSession('moss', r.session, r.name);
      registerSession('moss', process.pid, { sessionId: r.session, source: 'plugin' }, r.peer);
      focusSessionOwner(r.peer, process.pid);
      if (r.kind === 'bot') registerStableName('moss', r.peer, r.name);
      this.#record(r.peer, { title: r.title, ...(used === undefined ? {} : { usedAt: new Date(used).toISOString() }) });
      writeStatus(r.peer, r.status);
      registerListener('moss', process.pid, r.peer);
      writeHosted(r.peer);
      this.#known.set(r.peer, as);
    } catch (err) {
      debugLog('moss', `could not register ${r.peer}: ${failure(err)}`); // the next sync tries again
      this.#known.delete(r.peer);
    }
  }

  #record(peer: string, change: MossRecord): void {
    writeJsonAtomic(mossRecordFile(peer), { ...mossRecord(peer), ...change });
  }

  /** The session ended, was unused for long or no longer has the plugin, or MOSS stops: a sender hears that it is offline. */
  #leave(peer: string): void {
    this.#known.delete(peer);
    clearHosted(peer);
    clearListener(peer);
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

  async #handIn(r: Resident, messages: Message[]): Promise<void> {
    for (const msg of messages) {
      if (this.#stopped) return;
      try {
        // Asked each time: MOSS would start a stopped session again for a message.
        const now = (await this.#api.sessions.names()).find((s) => s.id === r.session);
        if (!now || now.state === 'ended') return await this.sync();
        // Withdrawn or past its sender's deadline while this one waited its turn.
        if (!pendingMessages(r.peer).some((m) => m.id === msg.id)) continue;
        // Under one id MOSS takes a message once, however often it is sent, also after a restart.
        await this.#api.conversation.send(r.session, mossTurn(msg), { sender: senderLine(msg), id: msg.id });
      } catch (err) {
        debugLog('moss', `${msg.id} to ${r.peer} was not taken: ${codeOf(err)} ${failure(err)}`);
        if (REFUSED.has(codeOf(err))) {
          refuseMessage(r.peer, msg.id, refusal(err));
          continue;
        }
        this.#retryAt.set(msg.id, Date.now() + RETRY_MS);
        return;
      }
      // MOSS has it in the session's log. This line is what the sender waits for.
      this.#done.add(msg.id);
      this.#retryAt.delete(msg.id);
      this.#used.set(r.session, Date.now());
      appendTranscript(r.peer, `${messageMarker(msg.id)} handed to MOSS`);
      archiveSettled(r.peer, msg.id);
    }
  }

  /**
   * The peer a session speaks as: its own, or its bot's for a routine's run, whose answers belong in the bot's
   * conversation. A MOSS that names a bot's conversation without the bot's id leaves that to be learned when the bot
   * itself is heard; until then the run speaks for itself.
   */
  async #speaker(asker: ContactAsker): Promise<string | undefined> {
    if (asker.kind === 'side-thread' && asker.bot !== undefined) {
      const bot = [...this.#residents.values()].find((r) => r.kind === 'bot' && (r.bot ?? mossRecord(r.peer)?.bot) === asker.bot);
      if (bot) return bot.peer;
    }
    this.#used.set(asker.id, Date.now());
    this.#spoke.add(asker.id);
    if (!this.#residents.has(asker.id)) await this.sync();
    const r = this.#residents.get(asker.id);
    if (r?.kind === 'bot' && asker.bot !== undefined && mossRecord(r.peer)?.bot !== asker.bot) this.#record(r.peer, { bot: asker.bot });
    return r?.peer;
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
      const answer = await this.#run(['send', '--as', as, '--to', args.address, '--until', String(until)], { input: args.text, timeoutMs: SEND_MS + 5_000 });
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
