import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withoutSessionMarkers } from '../core/agents.ts';
import { ensureDir, readJson, stateDir } from '../core/paths.ts';
import { isSameProcess } from '../core/proc.ts';
import { sandboxSpawnBlock } from '../core/sandbox-launch.ts';

export interface WebHost {
  pid: number;
  procStart?: string;
  port: number;
  key: string;
}

export const webDir = () => path.join(stateDir(), 'web');
export const webFile = () => path.join(webDir(), 'server.json');
export const origin = (host: WebHost) => `http://127.0.0.1:${host.port}`;
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function running(): WebHost | undefined {
  const host = readJson<WebHost>(webFile());
  if (!host || !Number.isInteger(host.port) || host.port < 1 || host.port > 65535 ||
      !/^[a-f0-9]{64}$/.test(host.key) || !isSameProcess(host.pid, host.procStart)) return undefined;
  return host;
}

export async function stopWeb(): Promise<string> {
  const host = running();
  if (!host) return 'The web UI is already stopped.';
  const response = await fetch(origin(host) + '/api/stop', {
    method: 'POST', headers: { authorization: `Bearer ${host.key}`, 'content-type': 'application/json' },
    body: '{}', redirect: 'error', signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error('The web UI did not confirm shutdown.');
  return 'Stopped the web UI. The agents keep running.';
}

/** A plugin installation has its own server entry, so foreground starts work without a global CLI. */
function serverArgs(): string[] {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const file of [path.join(here, 'web.mjs'), path.join(here, 'main.ts')]) {
    if (fs.existsSync(file)) return [file];
  }
  return [process.argv[1], 'web-host'];
}

async function ensureWeb(): Promise<WebHost> {
  const lock = path.join(ensureDir(webDir()), 'launch');
  const deadline = Date.now() + 10_000;
  do {
    const current = running();
    if (current) return current;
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
      const other = running();
      if (other) return other;
      const child = spawn(process.execPath, serverArgs(), {
        stdio: 'ignore', detached: true, env: withoutSessionMarkers(process.env),
      });
      let failure: Error | undefined;
      child.once('error', (err) => { failure = err; });
      child.unref();
      do {
        await delay(60);
        if (failure) throw failure;
        if (child.exitCode !== null || child.signalCode) throw new Error('The Telepathy web server could not start.');
        const host = running();
        if (host) return host;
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
