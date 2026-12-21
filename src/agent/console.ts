import fs from 'node:fs';
import { type ControlCommand, type ControlResult, control, commandProblem, liveSettings, type LiveSettings } from '../acp/controls.ts';
import { type Agent, agentLabel } from '../core/agents.ts';
import { deliverLocal } from '../core/deliver.ts';
import { type AgentEntry, consoleId, hostAlive, readState, runningEntries, transcriptFile } from './spec.ts';
import { openPermission } from './tools.ts';

export interface SessionRow {
  id: string;
  address: string;
  ref?: string;
  device: string;
  harness: Agent;
  label: string;
  description: string;
  cwd: string;
  parent?: string;
  origin: 'cli' | 'run' | 'agent';
  status: 'working' | 'idle' | 'starting' | 'waiting';
  startedAt: string;
  updatedAt: number;
  model?: string;
  effort?: string;
  legacy: boolean;
}

export interface SessionView {
  row: SessionRow;
  settings?: LiveSettings;
  transcript: TranscriptPart;
  permission?: { id: string; label: string };
}

export interface Range { after?: number; before?: number }
interface TranscriptPart { start: number; end: number; size: number; text: string }

export function runningFor(device?: string): AgentEntry[] {
  return runningEntries().filter(({ spec }) => !device || spec.remote?.device === device);
}

export function entryFor(key: string, device?: string): AgentEntry {
  const match = runningFor(device).find((entry) => consoleId(entry.spec) === key);
  if (!match) throw new Error('That ACP session has stopped or is unavailable.');
  return match;
}

export function sessionRow(entry: AgentEntry): SessionRow {
  const { dir, spec, state } = entry;
  let updatedAt = Date.parse(spec.createdAt);
  try { updatedAt = fs.statSync(transcriptFile(dir)).mtimeMs; } catch { /* still starting */ }
  const offer = state?.control && liveSettings(dir)?.offer;
  const setting = (kind: 'model' | 'effort') => state?.settings?.find((s) => s.startsWith(kind + ' '))?.slice(kind.length + 1);
  return {
    id: consoleId(entry.spec), address: state?.address ?? `${spec.harness}:${spec.slug}`, ref: state?.peerId,
    device: 'local', harness: spec.harness, label: agentLabel(spec.harness), description: spec.description,
    cwd: spec.cwd, parent: spec.origin ? undefined : spec.parent.address, origin: spec.origin ?? 'agent',
    status: state?.status === 'starting' ? 'starting' : openPermission(dir) ? 'waiting' : state?.working ? 'working' : 'idle',
    startedAt: spec.createdAt, updatedAt,
    model: (offer && offer.model?.current) || setting('model'),
    effort: (offer && offer.effort?.current) || setting('effort'),
    legacy: state?.status === 'ready' && !state.control,
  };
}

const PAGE = 64 * 1024;

/** Byte cursors, aligned to complete UTF-8 characters. A poll reads only what the host appended. */
export function transcriptPart(dir: string, range: Range): TranscriptPart {
  const { before, after } = range;
  for (const n of [before, after]) {
    if (n !== undefined && (!Number.isSafeInteger(n) || n < 0)) throw new Error('Invalid transcript position.');
  }
  if (before !== undefined && after !== undefined) throw new Error('Specify a single transcript position.');
  let fd;
  try {
    fd = fs.openSync(transcriptFile(dir), fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { start: 0, end: 0, size: 0, text: '' };
    throw new Error('Cannot open this transcript.');
  }
  try {
    const { size } = fs.fstatSync(fd);
    const start = after !== undefined && after <= size ? after : Math.max(0, Math.min(before ?? size, size) - PAGE);
    const end = Math.min(before ?? size, size, start + PAGE);
    if (end <= start) return { start, end: start, size, text: '' };
    const buf = Buffer.alloc(Math.min(size - start, end - start + 1));
    const read = fs.readSync(fd, buf, 0, buf.length, start);
    let lo = 0, hi = Math.min(end - start, read);
    if (after === undefined || after > size) {
      // Include a split code point at the end of the earlier page.
      while (lo < hi && (buf[lo] & 0xc0) === 0x80) lo++;
    }
    while (hi > lo && hi < read && (buf[hi] & 0xc0) === 0x80) hi--;
    return { start: start + lo, end: start + hi, size, text: buf.toString('utf8', lo, hi) };
  } finally { fs.closeSync(fd); }
}

export function sessionView(entry: AgentEntry, range: Range): SessionView {
  const permission = openPermission(entry.dir);
  return {
    row: sessionRow(entry), transcript: transcriptPart(entry.dir, range),
    settings: entry.state?.control ? liveSettings(entry.dir) : undefined,
    permission: permission && { id: permission.id, label: permission.label },
  };
}

export async function operatorCommand(entry: AgentEntry, command: ControlCommand): Promise<ControlResult> {
  const problem = commandProblem(command);
  if (problem) return { ok: false, error: problem };
  if (entry.state?.control || command.op !== 'send') return control(entry, command);
  // A pre-upgrade host has an inbox, but no direct ACP controls. Use the existing confirmed peer path.
  const state = readState(entry.dir);
  if (state?.status !== 'ready' || !state.peerId || state.pid !== entry.state?.pid || !hostAlive(state)) {
    return { ok: false, error: 'This session is not ready.' };
  }
  const sender = { id: 'telepathy-console', name: 'Telepathy console', address: 'telepathy:console', agent: entry.spec.harness };
  const sent = await deliverLocal(sender, state.peerId,
    `From the Telepathy console. Respond in this session's transcript. There is no reply address.\n\n${command.message}`);
  return sent.ok ? { ok: true, text: `Sent through the older host's peer inbox. ${sent.status}` } : sent;
}
