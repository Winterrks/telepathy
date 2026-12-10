import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { withoutSessionMarkers } from '../core/agents.ts';
import { envDurationMs, readJson, writeJsonAtomic } from '../core/paths.ts';
import { inTestSandbox, resolveOnPath } from '../core/sandbox-launch.ts';
import { bridgeAlive, bridgeDir, keepRunningFile } from './state.ts';

/** How long after one attempt to start the bridge another one waits, so a bridge that keeps dying isn't looped. */
const reviveEveryMs = () => envDurationMs('TELEPATHY_BRIDGE_REVIVE_MS', 10 * 60_000);
const attemptFile = () => path.join(bridgeDir(), 'revive.json');

/**
 * Starts this device's bridge again when it should be running and isn't: it crashed, the machine restarted, or
 * something killed it. A bridge writes keep-running.json when it comes up and only `telepathy bridge stop` removes
 * it, so a bridge never started, or stopped on purpose, stays off. Called when a telepathy server starts and from
 * the daily update check. Returns whether it started one.
 */
export function reviveBridge(): boolean {
  if (process.env.TELEPATHY_BRIDGE_REVIVE === '0') return false;
  // Tests start and kill bridges of their own; only a test that asks for it gets one started again.
  if (inTestSandbox() && process.env.TELEPATHY_BRIDGE_REVIVE !== '1') return false;
  try {
    const keep = readJson<{ entry?: unknown; port?: unknown }>(keepRunningFile());
    if (!keep || bridgeAlive()) return false;
    // A bridge handing over to a newer install is down for a few seconds, and the folder changed when it left.
    if (Date.now() - fs.statSync(bridgeDir()).mtimeMs < 60_000) return false;
    const last = readJson<{ at?: unknown }>(attemptFile());
    if (typeof last?.at === 'number' && Date.now() - last.at < reviveEveryMs()) return false;
    const entry = typeof keep.entry === 'string' && fs.existsSync(keep.entry) ? keep.entry : resolveOnPath('telepathy');
    if (!entry) return false;
    writeJsonAtomic(attemptFile(), { at: Date.now() });
    // The bridge belongs to no session: a session's inbox socket in its environment would post into that session.
    // And on the port it ran on: the one other devices know, even if this process's environment names another.
    const env = withoutSessionMarkers(process.env);
    if (typeof keep.port === 'number') env.TELEPATHY_BRIDGE_PORT = String(keep.port);
    const log = fs.openSync(path.join(bridgeDir(), 'daemon.log'), 'a', 0o600);
    fs.writeSync(log, 'telepathy bridge: it should be running and is not (a crash, a restart of this machine); starting it again.\n');
    const script = /\.(mjs|js|ts)$/.test(entry);
    const child = spawn(script ? process.execPath : entry, script ? [entry, 'bridge', 'run'] : ['bridge', 'run'], {
      detached: true,
      stdio: ['ignore', log, log],
      env,
    });
    child.on('error', () => {});
    child.unref();
    fs.closeSync(log);
    return true;
  } catch {
    return false;
  }
}
