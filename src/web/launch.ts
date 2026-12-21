import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withoutSessionMarkers } from '../core/agents.ts';
import { ensureDir, readJson, stateDir, writeJsonAtomic } from '../core/paths.ts';
import { mcpChildEnv } from '../mcp-env.ts';
import { VERSION } from '../core/version.ts';
import { isNewer } from '../core/installs.ts';
import { isSameProcess } from '../core/proc.ts';
import { sandboxSpawnBlock } from '../core/sandbox-launch.ts';

export interface WebHost {
  pid: number;
  procStart?: string;
  port: number;
  key: string;
  /** Absent on the initial 0.16.0 service, which only knew about browser activity. */
  tracksOwners?: boolean;
  version?: string;
}

export const webDir = () => path.join(stateDir(), 'web');
export const webFile = () => path.join(webDir(), 'server.json');
const pauseFile = () => path.join(webDir(), 'paused.json');
export const webPaused = () => fs.existsSync(pauseFile());
export const pauseWeb = () => writeJsonAtomic(pauseFile(), { at: new Date().toISOString() });
export const origin = (host: WebHost) => `http://127.0.0.1:${host.port}`;
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function running(): WebHost | undefined {
  const host = readJson<WebHost>(webFile());
  if (!host || !Number.isInteger(host.port) || host.port < 1 || host.port > 65535 ||
      !/^[a-f0-9]{64}$/.test(host.key) || !isSameProcess(host.pid, host.procStart)) return undefined;
  return host;
}

export function webStatus(): string {
  const host = running();
  if (host) return `running locally (pid ${host.pid}) · open with telepathy web`;
  return webPaused() ? 'paused · resume with telepathy web' : 'stopped';
}

export async function stopWeb(): Promise<string> {
  // Set this before asking the server to stop so another runtime cannot immediately replace it.
  pauseWeb();
  const host = running();
  if (!host) return 'The web UI is already stopped. Automatic startup is paused until telepathy web.';
  const response = await fetch(origin(host) + '/api/stop', {
    method: 'POST', headers: { authorization: `Bearer ${host.key}`, 'content-type': 'application/json' },
    body: '{}', redirect: 'error', signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error('The web UI did not confirm shutdown.');
  return 'Stopped the web UI. The agents keep running. Use telepathy web to resume automatic startup.';
}

function needsRefresh(host: WebHost, automatic: boolean): boolean {
  // A background watchdog must never interrupt an existing dashboard. On an explicit open
  // a newer CLI can take over the same URL once it has loaded its assets.
  return !automatic && !!host.tracksOwners && VERSION !== '0.0.0-dev' &&
    (!host.version || isNewer(VERSION, host.version));
}

/** Called only by the replacement under the launch lock. The private key never crosses argv or env. */
export async function takeOverWeb(): Promise<WebHost | undefined> {
  const pid = process.env.TELEPATHY_WEB_UPGRADE_PID;
  delete process.env.TELEPATHY_WEB_UPGRADE_PID;
  if (!pid) return;
  const previous = running();
  if (!previous || String(previous.pid) !== pid || !needsRefresh(previous, false) || webPaused()) {
    throw new Error('The previous dashboard changed while opening it.');
  }
  // 0.16.1 and 0.16.2 understand only stop, which also writes a pause marker.
  const route = previous.version ? '/api/handoff' : '/api/stop';
  const response = await fetch(origin(previous) + route, {
    method: 'POST', headers: { authorization: `Bearer ${previous.key}`, 'content-type': 'application/json' },
    body: '{}', redirect: 'error', signal: AbortSignal.timeout(3000),
  });
  if (!response.ok || !(await response.json() as { ok?: boolean }).ok) throw new Error('Dashboard handoff failed.');
  if (!previous.version) fs.rmSync(pauseFile(), { force: true });
  return previous;
}

/** A plugin installation has its own server entry, so foreground starts work without a global CLI. */
function serverArgs(): string[] {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const file of [path.join(here, 'web.mjs'), path.join(here, 'main.ts')]) {
    if (fs.existsSync(file)) return [file];
  }
  return [path.resolve(process.argv[1]), 'web-host'];
}

export function ensureWeb(automatic: true): Promise<WebHost | undefined>;
export function ensureWeb(automatic?: false): Promise<WebHost>;
export async function ensureWeb(automatic = false): Promise<WebHost | undefined> {
  if (!automatic && webPaused()) fs.rmSync(pauseFile(), { force: true });
  const lock = path.join(ensureDir(webDir()), 'launch');
  const deadline = Date.now() + 10_000;
  do {
    if (automatic && webPaused()) return;
    const current = running();
    if (current && !needsRefresh(current, automatic)) return current;
    try {
      fs.mkdirSync(lock, { mode: 0o700 });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      if (Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) > 15_000) {
        fs.rmSync(lock, { recursive: true, force: true });
      }
      await delay(80);
      continue;
    }
    try {
      if (automatic && webPaused()) return;
      const other = running();
      if (other && !needsRefresh(other, automatic)) return other;
      // An in-process OpenCode plugin can be running in a bundled Bun executable. Launching
      // process.execPath there would open another copy of the harness.
      const node = process.versions.bun ? 'node' : process.execPath;
      const home = path.resolve(stateDir());
      const env = mcpChildEnv(withoutSessionMarkers(process.env));
      env.TELEPATHY_HOME = home;
      delete env.TELEPATHY_WEB_UPGRADE_PID;
      if (other) env.TELEPATHY_WEB_UPGRADE_PID = String(other.pid);
      for (const name of ['CLAUDE_CONFIG_DIR', 'OPENCODE_DB']) {
        const value = process.env[name];
        if (value) env[name] = value;
      }
      const child = spawn(node, serverArgs(), {
        stdio: 'ignore', detached: true, cwd: home, env,
      });
      let failure: Error | undefined;
      child.once('error', (err) => { failure = err; });
      child.unref();
      do {
        await delay(60);
        if (automatic && webPaused()) return;
        if (failure) throw failure;
        if (child.exitCode !== null || child.signalCode) throw new Error('The Telepathy web server could not start.');
        const host = running();
        if (host && host.pid !== other?.pid) return host;
      } while (Date.now() < deadline);
    } finally { fs.rmSync(lock, { recursive: true, force: true }); }
  } while (Date.now() < deadline);
  throw new Error('Timed out starting the Telepathy web server.');
}

export async function openWeb(id?: string, launch = true): Promise<string> {
  const host = await ensureWeb();
  // Fragments are not sent in HTTP requests or referrers. The app removes this before rendering.
  const url = `${origin(host)}/${id ? 'session/' + encodeURIComponent(id) : ''}#${host.key}`;
  if (!launch) return url;
  const [bin, ...args] = process.platform === 'darwin' ? ['open', url]
    : process.platform === 'win32' ? ['rundll32.exe', 'url.dll,FileProtocolHandler', url] : ['xdg-open', url];
  if (sandboxSpawnBlock(bin)) throw new Error('Browser launch is disabled in this sandbox.');
  await new Promise<void>((resolve, reject) => {
    const child = spawn(bin, args, { stdio: 'ignore', env: withoutSessionMarkers(process.env) });
    child.once('error', reject);
    child.once('exit', (code) => code === 0 ? resolve() : reject(new Error('Browser launch failed.')));
    // Some desktop handlers stay alive as long as the new tab.
    const timer = setTimeout(() => { child.unref(); resolve(); }, 1800).unref();
    child.once('close', () => clearTimeout(timer));
  });
  return 'Opened Telepathy in your browser.';
}

/** Parent-facing instructions never include an authenticated browser URL. */
export async function webHint(address: string, id: string, foreground?: boolean): Promise<string> {
  const command = `telepathy web ${address}`;
  if (!foreground) return `Open this session with \`${command}\`.`;
  try {
    await openWeb(id);
    return `Opened ${address} in the local browser. Reopen with \`${command}\`.`;
  } catch {
    return `Couldn't open a browser here. The agent still runs. Open it with \`${command}\` or use \`${command} --no-open\` in a private terminal.`;
  }
}
