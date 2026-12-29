import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AcpSession } from './host.ts';
import { type ModelChange, modelLabel, type Offer, SessionSettings } from '../agent/configure.ts';
import { type AgentEntry, hostAlive, readState } from '../agent/spec.ts';
import { ensureDir, readJson, writeJsonAtomic } from '../core/paths.ts';
import { MAX_MESSAGE_CHARS } from '../core/messages.ts';

/**
 * Only the process holding the ACP connection can change its settings or submit an operator's prompt.
 * One private mailbox per host lifetime. Requests are claimed by rename, expire if unclaimed and never
 * carry over to another process, even if a stopped agent later resumes with the same name.
 */
export type ControlCommand = { op: 'model'; model?: string; effort?: string } | { op: 'send'; message: string };
export type ControlResult = { ok: true; text: string; pending?: boolean } | { ok: false; error: string };
export interface LiveSettings {
  offer: Pick<Offer, 'model' | 'effort'>;
  /** When this host started, in ms: a harness updated since then offers something else to a new agent. */
  since?: number;
  pending?: ModelChange;
  awaiting?: number;
  error?: string;
}

export const liveSettings = (dir: string) => readJson<LiveSettings>(path.join(dir, 'options.json'));
const mailbox = (dir: string, id: string) => path.join(dir, `control-${id}`);

export function commandProblem(cmd: ControlCommand): string | undefined {
  if (cmd?.op === 'send') {
    if (typeof cmd.message !== 'string' || !cmd.message.trim()) return 'Enter a message.';
    if (cmd.message.length > MAX_MESSAGE_CHARS) return `Messages may contain up to ${MAX_MESSAGE_CHARS} characters.`;
    return undefined;
  }
  if (cmd?.op !== 'model') return 'Unknown session command.';
  for (const value of [cmd.model, cmd.effort]) {
    if (value !== undefined && (typeof value !== 'string' || !value.trim() || value.length > 1024 || /[\u0000-\u001f]/.test(value))) {
      return 'Invalid model or effort.';
    }
  }
  if (!cmd.model && !cmd.effort) return 'Specify a model, an effort level or both.';
}

/**
 * What a caller has to know about a change to a busy agent. The host asks no harness to change in the middle of a
 * turn, so this holds for all of them, and a message that joins the running turn is worked on at the old settings too.
 */
export function waitingChange(wanted: ModelChange, offer: Pick<Offer, 'model' | 'effort'>): string {
  const keys = (['model', 'effort'] as const).filter((key) => wanted[key]);
  const now = keys.flatMap((key) => {
    const { current, choices } = offer[key] ?? {};
    return current ? [`${key} ${key === 'model' ? modelLabel(choices ?? [], current) : current}`] : [];
  });
  return (
    `Not applied yet: the agent is in the middle of a turn. ${keys.map((key) => `${key} ${wanted[key]}`).join(' and ')} will be set when that turn ends. ` +
    `Until then it goes on with ${now.length ? now.join(' and ') : 'its current settings'}, also for a message you send it now that joins this turn. ` +
    'The transcript then says "Applied", or why the change failed.'
  );
}

export function serveControls(
  dir: string,
  session: AcpSession,
  settings: SessionSettings,
  write: (text: string) => void,
  submit: (text: string) => Promise<boolean>,
  changed: (offer: Offer) => void,
) {
  const id = crypto.randomUUID();
  const box = ensureDir(mailbox(dir, id));
  const since = Date.now();
  let closed = false;
  let pending: ModelChange | undefined;
  let awaiting = 0;
  let error: string | undefined;
  const publish = () => {
    if (closed) return;
    const { model, effort } = settings.offer;
    writeJsonAtomic(path.join(dir, 'options.json'), { offer: { model, effort }, since, pending, error, awaiting } satisfies LiveSettings);
  };
  session.onConfigChanged((update) => {
    if (settings.update(update)) publish();
  });
  publish();

  const handle = async (command: ControlCommand): Promise<ControlResult> => {
    const problem = commandProblem(command);
    if (problem) return { ok: false, error: problem };
    if (command.op === 'send') {
      const queued = session.pending();
      if (awaiting >= 16) return { ok: false, error: 'Wait for the session to accept the pending messages.' };
      awaiting++;
      publish();
      const accepted = submit(command.message);
      void accepted.then((ok) => {
        awaiting--;
        if (!ok && !closed) write('\n\n> The adapter did not accept a message from the console.\n');
        publish();
      });
      if (queued) {
        return { ok: true, pending: true, text: 'Submitted to the running host. It will go into the current turn if supported, otherwise the next turn.' };
      }
      // A slow first response is not a failure. Never retry a prompt that could already be on the wire.
      let timer: NodeJS.Timeout | undefined;
      const ok = await Promise.race([
        accepted,
        new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), 1500); }),
      ]);
      clearTimeout(timer);
      if (ok === undefined) return { ok: true, pending: true, text: 'Submitted to the host. Waiting for the adapter.' };
      return ok ? { ok: true, text: 'Message accepted by the session.' } : { ok: false, error: 'The adapter did not accept that message. Check the transcript.' };
    }
    if (pending) return { ok: false, error: 'A settings change is still pending.' };
    const wanted = { model: command.model, effort: command.effort };
    settings.validate(wanted);
    const queued = session.pending();
    pending = wanted;
    error = undefined;
    publish();
    let result: ControlResult = { ok: true, pending: true, text: waitingChange(wanted, settings.offer) };
    const job = session.betweenTurns(async () => {
      if (closed) return;
      try {
        const applied = await settings.apply(wanted);
        const done = `Applied ${applied.settings.join(', ')}.`;
        result = { ok: true, text: `${done} It counts from the agent's next turn, which starts with the next message to it.` };
        write(`\n\n> ${done}\n`);
      } catch (err) {
        const { model, effort } = settings.offer;
        const actual = [model?.current && `model ${modelLabel(model.choices, model.current)}`, effort?.current && `effort ${effort.current}`].filter(Boolean);
        error = (err as Error).message + (actual.length ? ` Current settings: ${actual.join(', ')}.` : '');
        result = { ok: false, error };
        if (!closed) write(`\n\n> Settings change failed. ${error}\n`);
      } finally {
        pending = undefined;
        if (!closed) {
          changed(settings.offer);
          publish();
        }
      }
    });
    if (!queued) await job;
    return result;
  };

  const take = async (name: string) => {
    const file = path.join(box, name);
    try {
      fs.renameSync(file, file + '.claimed');
    } catch {
      return;
    }
    const request = readJson<{ command: ControlCommand; until: number }>(file + '.claimed');
    fs.rmSync(file + '.claimed', { force: true });
    if (!request || !(request.until > Date.now())) return;
    let result: ControlResult;
    try {
      result = await handle(request.command);
    } catch (err) {
      result = { ok: false, error: (err as Error).message };
    }
    if (!closed && request.until > Date.now()) writeJsonAtomic(file + '.reply', result);
  };
  const drain = () => {
    if (closed) return;
    try {
      for (const file of fs.readdirSync(box).sort()) {
        if (/^\d+-[0-9a-f]+\.json$/.test(file)) void take(file).catch(() => {});
      }
    } catch { /* a closing host */ }
  };
  const timer = setInterval(drain, 1000).unref();
  let watcher: fs.FSWatcher | undefined;
  try {
    watcher = fs.watch(box, { persistent: false }, drain);
    watcher.on('error', () => watcher?.close());
  } catch { /* periodic drain also covers filesystems without watch */ }
  return {
    id,
    close() {
      closed = true;
      watcher?.close();
      clearInterval(timer);
      fs.rmSync(box, { recursive: true, force: true });
    },
  };
}

export async function control(entry: AgentEntry, command: ControlCommand): Promise<ControlResult> {
  const problem = commandProblem(command);
  if (problem) return { ok: false, error: problem };
  const current = readState(entry.dir);
  if (current?.status !== 'ready' || !hostAlive(current) || current.control !== entry.state?.control) {
    return { ok: false, error: 'This session is no longer running.' };
  }
  if (!current.control) return { ok: false, error: 'This agent started with an older host. Only updated ACP hosts support live settings.' };
  const box = mailbox(entry.dir, current.control);
  const file = path.join(box, `${Date.now()}-${crypto.randomBytes(10).toString('hex')}.json`);
  const until = Date.now() + 28_000;
  try {
    if (!fs.existsSync(box)) return { ok: false, error: 'The host has closed its controls.' };
    writeJsonAtomic(file, { command, until });
    while (Date.now() < until) {
      const answer = readJson<ControlResult>(file + '.reply');
      if (answer) return answer;
      if (!fs.existsSync(box)) break;
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    return { ok: false, error: 'The host did not confirm the command. Check the transcript before trying again.' };
  } finally {
    fs.rmSync(file, { force: true });
    fs.rmSync(file + '.reply', { force: true });
  }
}
