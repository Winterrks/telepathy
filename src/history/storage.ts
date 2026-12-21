import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import { type AgentEntry, readState, readSpec, hostAlive } from '../agent/spec.ts';
import { taskOpen } from '../agent/task.ts';
import { ensureDir, readJson, stateDir, writeJsonAtomic } from '../core/paths.ts';
import { isPeerAlive, readPeer } from '../core/peers.ts';
import { isSameProcess, procStart } from '../core/proc.ts';
import { nativeHistory } from './native.ts';

const logNames = ['transcript.md', 'host.log'];
export const historyFile = (dir: string) => path.join(dir, 'history.json');

export interface ArchiveRecord {
  sessionId?: string;
  /** Restore only archive marks that this cleanup set. */
  restoreNative?: boolean;
  archivedAt: string;
}

const lockFile = (dir: string) => path.join(stateDir(), 'history-locks',
  crypto.createHash('sha256').update(path.resolve(dir)).digest('hex') + '.json');

export function historyBusy(dir: string): boolean {
  const file = lockFile(dir);
  const marker = readJson<{ pid: number; start?: string }>(file);
  if (marker && isSameProcess(marker.pid, marker.start)) return true;
  if (!marker) {
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    return !!stat && Date.now() - stat.mtimeMs < 60_000;
  }
  return false;
}

export function lockHistory(dir: string): () => void {
  const file = lockFile(dir);
  ensureDir(path.dirname(file));
  if (fs.existsSync(file)) {
    if (historyBusy(dir)) throw new Error('History is in use.');
    fs.unlinkSync(file);
  }
  const fd = fs.openSync(file, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, start: procStart(process.pid) }));
  } finally { fs.closeSync(fd); }
  return () => {
    if (readJson<{ pid: number }>(file)?.pid === process.pid) fs.rmSync(file, { force: true });
  };
}

export function stillStopped(entry: AgentEntry): boolean {
  const { dir, spec, state } = entry;
  const live = readState(dir);
  const current = readSpec(dir);
  if (!state || !live || !current || current.createdAt !== spec.createdAt || current.harness !== spec.harness ||
      current.slug !== spec.slug || current.cwd !== spec.cwd || current.parent?.id !== spec.parent?.id || live.sessionId !== state.sessionId || live.pid !== state.pid ||
      !['failed', 'stopped'].includes(live.status) || hostAlive(live)) return false;
  if (fs.existsSync(path.join(dir, 'resuming')) || taskOpen(dir)) return false;
  if (live.peerId && isPeerAlive(readPeer(live.peerId))) return false;
  return true;
}

/** Never follow links out of the host folder or count a save as inactive just because its parent folder is old. */
export function activity(entry: AgentEntry): number {
  const { spec, state, dir } = entry;
  const stamps = [spec.createdAt, state?.stoppedAt, spec.resume?.at].filter((s): s is string => !!s).map(Date.parse);
  let latest = Math.max(...stamps);
  const visit = (file: string, depth: number) => {
    const stat = fs.lstatSync(file);
    if (depth > 8 || (!stat.isFile() && !stat.isDirectory()) || (stat.isFile() && stat.nlink !== 1)) {
      throw new Error('Unexpected files in the agent folder.');
    }
    latest = Math.max(latest, stat.mtimeMs);
    if (stat.isDirectory()) for (const name of fs.readdirSync(file)) visit(path.join(file, name), depth + 1);
  };
  visit(dir, 0);
  return latest;
}

export function oldLogBytes(dir: string): number {
  let total = 0;
  for (const name of logNames) {
    const stat = fs.lstatSync(path.join(dir, name), { throwIfNoEntry: false });
    if (stat?.isFile() && stat.size >= 1024) total += stat.size;
  }
  return total;
}

/**
 * Publish a complete copy before removing the source. Never replace a file another operation created.
 * An interrupted copy leaves the input intact. Restore checks gzip's checksum during decompression.
 */
async function convert(source: string, dest: string, pack: boolean, valid: () => boolean): Promise<number> {
  const stat = fs.lstatSync(source, { throwIfNoEntry: false });
  if (!stat || (pack && stat.size < 1024)) return 0;
  if (!stat.isFile() || stat.nlink !== 1 || fs.existsSync(dest)) throw new Error('Log path is in use.');
  const tmp = `${dest}.${crypto.randomUUID()}.tmp`;
  try {
    const input = fs.createReadStream(source, { fd: fs.openSync(source, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)) });
    await pipeline(input, pack ? createGzip() : createGunzip(), fs.createWriteStream(tmp, { flags: 'wx', mode: 0o600 }));
    const size = fs.statSync(tmp).size;
    if (pack && size >= stat.size) return 0;
    const final = fs.lstatSync(source);
    if (final.ino !== stat.ino || final.dev !== stat.dev || final.mtimeMs !== stat.mtimeMs || final.size !== stat.size || !valid()) {
      throw new Error('The session changed during cleanup.');
    }
    fs.linkSync(tmp, dest);
    fs.unlinkSync(source);
    return stat.size - size;
  } finally { fs.rmSync(tmp, { force: true }); }
}

export function recordArchive(entry: AgentEntry, restoreNative: boolean): void {
  if (!stillStopped(entry)) throw new Error('Agent is active.');
  const sessionId = entry.state?.sessionId ?? entry.spec.resume?.sessionId;
  const record: ArchiveRecord = { sessionId, restoreNative, archivedAt: new Date().toISOString() };
  writeJsonAtomic(historyFile(entry.dir), record);
}

export async function compact(entry: AgentEntry): Promise<number> {
  if (!fs.existsSync(historyFile(entry.dir))) recordArchive(entry, false);
  let saved = 0;
  for (const name of logNames) {
    const file = path.join(entry.dir, name);
    saved += await convert(file, file + '.gz', true, () => stillStopped(entry));
  }
  return saved;
}

/** Called under the resume or history lock, before the next host opens its transcript for appending. */
export async function restoreHistory(entry: AgentEntry): Promise<void> {
  const { dir, spec, state } = entry;
  const file = historyFile(dir);
  if (!fs.existsSync(file)) return;
  if (!fs.lstatSync(file).isFile()) throw new Error('Invalid archive record.');
  const record = readJson<ArchiveRecord>(file);
  const sessionId = state?.sessionId ?? spec.resume?.sessionId;
  if (!record || record.sessionId !== sessionId || hostAlive(readState(dir))) throw new Error('History belongs to another launch.');
  const valid = () => readSpec(dir)?.createdAt === spec.createdAt && !hostAlive(readState(dir));
  if (record.restoreNative && sessionId) {
    const result = await nativeHistory({ harness: spec.harness, sessionId, cwd: spec.cwd }, { action: 'restore', apply: true, valid });
    if (result.status !== 'changed' && result.status !== 'unchanged') throw new Error(result.detail);
  }
  for (const name of logNames) {
    const original = path.join(dir, name);
    await convert(original + '.gz', original, false, valid);
  }
  fs.rmSync(file);
}
