import fs from 'node:fs';
import path from 'node:path';
import { type AgentEntry, agentsDir, consoleId, readSpec, readState, runsDir, retiredDir } from '../agent/spec.ts';
import { readJson, stateDir, writeJsonAtomic } from '../core/paths.ts';
import { isAgent } from '../core/agents.ts';
import { nativeHistory } from './native.ts';
import { activity, compact, historyBusy, historyFile, lockHistory, oldLogBytes, recordArchive, restoreHistory, stillStopped } from './storage.ts';

export interface MaintenanceOptions {
  action: 'organize' | 'archive' | 'restore';
  apply: boolean;
  days: number;
  harness?: string;
  target?: string;
}

export interface MaintenanceRow {
  id: string;
  agent: string;
  status: 'planned' | 'changed' | 'skipped' | 'failed' | 'unchanged';
  detail: string;
  bytes?: number;
  saved?: number;
}

function entries(): AgentEntry[] {
  const found: AgentEntry[] = [];
  for (const root of [agentsDir(), runsDir(), retiredDir()]) {
    const stat = fs.lstatSync(root, { throwIfNoEntry: false });
    if (!stat?.isDirectory()) continue;
    for (const name of fs.readdirSync(root, { withFileTypes: true })) {
      if (!name.isDirectory()) continue;
      const dir = path.join(root, name.name);
      const spec = readSpec(dir);
      const state = readState(dir);
      if (!spec || !isAgent(spec.harness) || typeof spec.slug !== 'string' || typeof spec.createdAt !== 'string' ||
          typeof spec.cwd !== 'string' || !path.isAbsolute(spec.cwd) || typeof spec.parent?.id !== 'string' ||
          !state || !Number.isInteger(state.pid) || typeof state.peerId !== 'undefined' && typeof state.peerId !== 'string') continue;
      if (root === agentsDir() && name.name !== `${spec.harness}-${spec.slug}`) continue;
      if (root === runsDir() && spec.origin !== 'run') continue;
      if (root === retiredDir() && name.name !== consoleId(spec)) continue;
      found.push({ dir, spec, state });
    }
  }
  return found;
}

function address(entry: AgentEntry) {
  return entry.state?.address ?? `${entry.spec.harness}:${entry.spec.slug}`;
}

async function maintainOne(entry: AgentEntry, options: MaintenanceOptions, cutoff: number): Promise<MaintenanceRow> {
  const { dir, spec, state } = entry;
  const row = { id: consoleId(spec), agent: address(entry) };
  const skip = (detail: string): MaintenanceRow => ({ ...row, status: 'skipped', detail });
  let release: (() => void) | undefined;
  try {
    if (!stillStopped(entry)) return skip('Live, resuming, or missing a confirmed stop.');
    if (historyBusy(dir)) return skip('History is in use.');
    if (options.action === 'restore') {
      if (!fs.existsSync(historyFile(dir))) return skip('No local archive.');
      if (!options.apply) return { ...row, status: 'planned', detail: 'Restore Telepathy logs and any native archive made by cleanup.' };
      release = lockHistory(dir);
      if (!stillStopped(entry)) return skip('Activity changed.');
      await restoreHistory(entry);
      return { ...row, status: 'changed', detail: 'Restored Telepathy history.' };
    }
    const archive = options.action === 'archive';
    if (fs.existsSync(historyFile(dir))) return skip('Already in cold storage.');
    if (state?.worktreeKept || (spec.worktree && fs.existsSync(spec.worktree.path))) return skip('A retained worktree belongs to this agent.');
    const last = activity(entry);
    if (!Number.isFinite(last)) return skip('Unknown last activity.');
    if (archive && last >= cutoff) return skip('Recent Telepathy activity.');
    const bytes = archive ? oldLogBytes(dir) : 0;
    const sessionId = state?.sessionId ?? spec.resume?.sessionId;
    if (options.apply) release = lockHistory(dir);
    let recorded = false;
    const valid = () => stillStopped(entry) && (recorded || activity(entry) === last);
    const beforeArchive = () => {
      if (!valid()) throw new Error('The saved session changed.');
      recordArchive(entry, true);
      recorded = true;
    };
    const managed = spec.origin !== 'run' || spec.nativeOwned === true;
    const native = sessionId && managed
      ? await nativeHistory({ harness: spec.harness, sessionId, cwd: spec.cwd }, {
        action: options.action, apply: options.apply, ...(archive ? { cutoff, beforeArchive } : {}), valid,
      })
      : { status: 'unsupported', detail: 'No owned native session.' } as const;
    if (native.status === 'failed') return { ...row, status: 'failed', detail: native.detail };
    if (native.status === 'skipped') return skip(native.detail);
    if (!archive || (!bytes && (native.status === 'unsupported' || native.status === 'unchanged'))) {
      if (native.status === 'unsupported') return skip(native.detail);
      return { ...row, status: native.status, detail: native.detail };
    }
    if (!valid()) return skip('Activity changed during the scan.');
    if (!options.apply) return { ...row, status: 'planned', detail: native.detail, bytes };
    const saved = await compact(entry);
    return { ...row, status: 'changed', detail: native.detail, bytes, saved };
  } catch {
    return { ...row, status: 'failed', detail: 'Could not safely finish the history operation. Check the saved files.' };
  } finally { release?.(); }
}

/** Only Telepathy's own host records are seeds. Never infer ownership from a thread name, folder or prompt text. */
export async function maintainHistory(options: MaintenanceOptions): Promise<MaintenanceRow[]> {
  if (!Number.isSafeInteger(options.days) || options.days < 1 || options.days > 36500) throw new Error('Use a positive number of days (1–36500).');
  if (options.harness && !isAgent(options.harness)) throw new Error('Unknown harness.');
  if (options.action === 'restore' && !options.target) throw new Error('Choose a single history record to restore.');
  const targets = entries().filter((entry) => (!options.harness || entry.spec.harness === options.harness) &&
    (!options.target || [address(entry), consoleId(entry.spec), entry.state?.peerId].includes(options.target)));
  if (options.target && targets.length !== 1) throw new Error('Specify one exact agent address, ref or history ID.');
  const cutoff = Date.now() - options.days * 86_400_000;
  const rows: MaintenanceRow[] = [];
  for (const entry of targets) rows.push(await maintainOne(entry, options, cutoff));
  return rows;
}

/** Retention for new launches. Older installs' records require an explicit cleanup preview and --apply. */
export function cleanupDays(): number | undefined {
  const value = readJson<{ cleanupDays?: number | null }>(path.join(stateDir(), 'config.json'))?.cleanupDays;
  if (value === undefined) return 30;
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 36500 ? value : undefined;
}

/** Opportunistic housekeeping only. No timer, external scheduler or extra agent to keep alive. */
export async function maintainOnUse(): Promise<void> {
  const days = cleanupDays();
  if (!days) return;
  const stamp = path.join(stateDir(), 'history-check.json');
  const due = () => Date.now() - (readJson<{ at: number }>(stamp)?.at ?? 0) >= 86_400_000;
  if (!due()) return;
  let release: (() => void) | undefined;
  try {
    release = lockHistory(stamp);
    if (!due()) return;
    const at = Date.now();
    writeJsonAtomic(stamp, { at });
    const cutoff = at - days * 86_400_000;
    const rows: MaintenanceRow[] = [];
    for (const entry of entries()) {
      if (entry.spec.nativeOwned !== true || Date.parse(entry.spec.createdAt) >= cutoff) continue;
      rows.push(await maintainOne(entry, { action: 'archive', apply: true, days }, cutoff));
    }
    writeJsonAtomic(stamp, {
      at, changed: rows.filter((row) => row.status === 'changed').length, failed: rows.filter((row) => row.status === 'failed').length,
      saved: rows.reduce((sum, row) => sum + (row.saved ?? 0), 0),
    });
  } catch { /* another process took the daily check, or storage is unavailable */ }
  finally { release?.(); }
}
