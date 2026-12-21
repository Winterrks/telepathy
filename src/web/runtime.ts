import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { bridgeAlive } from '../bridge/state.ts';
import { debugLog } from '../core/debug.ts';
import { configuredEnv, envDurationMs, readJson, writeJsonAtomic } from '../core/paths.ts';
import { isAlive, procStart } from '../core/proc.ts';
import { ensureWeb, origin, webDir, webFile, webPaused, type WebHost } from './launch.ts';

/**
 * One registration per long-lived Telepathy process, including plugin hosts without a bridge.
 * Only the web server reads the registrations. They never add a peer or a dashboard session.
 */
interface Owner {
  pid: number;
  start?: string;
}

const ownerDir = () => path.join(webDir(), 'owners');

/** A dead process can leave its registration behind. Check its start time too, in case the pid was reused. */
export function hasWebOwners(): boolean {
  const dir = ownerDir();
  let names: string[];
  try { names = fs.readdirSync(dir); }
  catch { return bridgeAlive(); }
  let live = false;
  for (const name of names) {
    if (!/^\d+-[0-9a-f-]+\.json$/.test(name)) continue;
    const file = path.join(dir, name);
    const owner = readJson<Owner>(file);
    if (!owner) continue;
    if (isAlive(owner.pid)) {
      const current = owner.start ? procStart(owner.pid) : undefined;
      if (!current || owner.start === current) {
        live = true;
        continue;
      }
    }
    try { fs.unlinkSync(file); } catch { /* already released */ }
  }
  return live || bridgeAlive();
}

export function automaticWebEnabled(): boolean {
  return process.env.TELEPATHY_DISABLED !== '1' && !/^(?:0|off|false|no)$/i.test(configuredEnv('TELEPATHY_WEB_AUTOSTART') ?? '');
}

let registration: { users: number; close: () => void } | undefined;

/** Never hold up an MCP handshake, prompt, or shutdown to start a browser service. */
export function keepWebRunning(): () => void {
  if (!automaticWebEnabled()) return () => {};
  if (!registration) {
    const file = path.join(ownerDir(), `${process.pid}-${crypto.randomUUID()}.json`);
    const owner: Owner = { pid: process.pid, start: procStart(process.pid) };
    let launching = false;
    let knownPid: number | undefined;
    let nextLegacyPing = 0;
    let closed = false;
    const check = () => {
      if (closed || launching) return;
      try {
        if (!fs.existsSync(file)) writeJsonAtomic(file, owner);
        if (webPaused()) return;
        const host = readJson<WebHost>(webFile());
        // A current server tracks owners itself, with no HTTP traffic. Keep an already-open 0.16.0
        // server alive across upgrades without interrupting the user's tabs or changing its address.
        if (host && host.pid === knownPid && isAlive(host.pid) && (host.tracksOwners || Date.now() < nextLegacyPing)) return;
        launching = true;
        void ensureWeb(true).then(async (web) => {
          knownPid = web?.pid;
          if (!web || web.tracksOwners || closed) return;
          const response = await fetch(origin(web) + '/api/ping', {
            method: 'POST', headers: { authorization: `Bearer ${web.key}`, 'content-type': 'application/json' },
            body: '{}', redirect: 'error', signal: AbortSignal.timeout(3000),
          });
          await response.body?.cancel();
          if (response.ok) nextLegacyPing = Date.now() + Math.min(5 * 60_000, envDurationMs('TELEPATHY_WEB_IDLE_MS', 30 * 60_000) / 3);
        })
          .catch(() => debugLog('web', 'dashboard startup failed, will retry'))
          .finally(() => { launching = false; });
      } catch {
        debugLog('web', 'dashboard state unavailable, will retry');
      }
    };
    const timer = setInterval(check, envDurationMs('TELEPATHY_WEB_CHECK_MS', 30_000)).unref();
    const close = () => {
      closed = true;
      clearInterval(timer);
      process.off('exit', close);
      try { fs.unlinkSync(file); } catch { /* the server also discards stale owners */ }
      registration = undefined;
    };
    registration = { users: 0, close };
    process.once('exit', close);
    check();
  }
  // An OpenCode service can have several plugin contexts alive in the same process.
  const current = registration;
  current.users++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--current.users === 0) current.close();
  };
}
