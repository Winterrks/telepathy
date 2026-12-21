import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ensureDir, readJson, stateDir } from './paths.ts';
import { isSameProcess, procStart, withProcessSnapshot } from './proc.ts';

type Lock = { pid: number; start?: string; at: string; token: string };

/** Manual, plugin and bridge updates share one lock. Publish it fully written, even on a busy machine. */
export function lockUpdates(): (() => void) | undefined {
  const file = path.join(ensureDir(stateDir()), 'auto-update.lock');
  const lock: Lock = { pid: process.pid, start: procStart(process.pid), at: new Date().toISOString(), token: randomUUID() };
  const temp = file + '.' + lock.token;
  fs.writeFileSync(temp, JSON.stringify(lock), { flag: 'wx', mode: 0o600 });
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        fs.linkSync(temp, file);
        return () => {
          if (readJson<Lock>(file)?.token === lock.token) fs.rmSync(file, { force: true });
        };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        const old = readJson<Lock>(file);
        if (old && isSameProcess(old.pid, old.start)) return;
        // A pre-upgrade process can briefly hold an empty file while it writes its PID.
        const stat = fs.statSync(file, { throwIfNoEntry: false });
        if (!stat) continue;
        if (!old && Date.now() - stat.mtimeMs < 60_000) return;
        if (stat.ino === fs.statSync(file, { throwIfNoEntry: false })?.ino) fs.rmSync(file, { force: true });
      }
    }
  } finally { fs.rmSync(temp, { force: true }); }
}

interface Host {
  pid: number;
  procStart?: string;
  sessionId?: string;
  peerId?: string;
  address?: string;
  status?: string;
  harnessSessionId?: string;
  slug?: string;
}

const entries = (dir: string) => fs.readdirSync(dir).filter((name) => !name.startsWith('.'));
const fields = ['pid', 'procStart', 'peerId', 'address', 'sessionId', 'harnessSessionId', 'slug'] as const;

/** Observe identity separately from package files. Never restore old state over a live conversation. */
export function sessionCheck() {
  const root = stateDir();
  const deviceFile = path.join(root, 'bridge', 'device.json');
  const deviceId = readJson<{ id: string }>(deviceFile)?.id;
  const webFile = path.join(root, 'web', 'server.json');
  const web = () => readJson<{ pid: number; procStart?: string; port: number; key: string }>(webFile);
  const dashboard = web();
  const active = dashboard && isSameProcess(dashboard.pid, dashboard.procStart);
  const hosts = new Map<string, Host>();
  withProcessSnapshot(() => {
    for (const kind of ['agents', 'acp-runs', 'headless']) {
      const dir = path.join(root, kind);
      if (!fs.existsSync(dir)) continue;
      for (const name of entries(dir)) {
        if (kind === 'headless' && !name.endsWith('.json')) continue;
        const file = kind === 'headless' ? path.join(dir, name) : path.join(dir, name, 'state.json');
        const host = readJson<Host>(file);
        if (host && (!host.status || host.status === 'ready') && isSameProcess(host.pid, host.procStart)) hosts.set(file, host);
      }
    }
  });
  return () => {
    const problems: string[] = [];
    if (active && !fs.existsSync(path.join(root, 'web', 'paused.json'))) {
      const current = web();
      if (!current || current.port !== dashboard.port || current.key !== dashboard.key || !isSameProcess(current.pid, current.procStart)) {
        problems.push('dashboard link changed or server exited');
      }
    }
    if (deviceId && readJson<{ id: string }>(deviceFile)?.id !== deviceId) problems.push('device identity changed');
    withProcessSnapshot(() => {
      for (const [file, before] of hosts) {
        const after = readJson<Host>(file);
        if (!after || !isSameProcess(before.pid, before.procStart) ||
            fields.some((name) => before[name] !== undefined && before[name] !== after[name]) ||
            (before.status === 'ready' && after.status !== 'ready')) {
          problems.push(path.relative(root, file) + ' stopped or changed identity during the update');
        }
      }
    });
    return { problems, count: new Set([...hosts.values()].map((h) => h.peerId ?? h.pid)).size };
  };
}
