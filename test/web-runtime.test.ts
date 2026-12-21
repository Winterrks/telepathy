import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { freePort } from './bridge-helpers.ts';
import { connectServer, fakeAgent, killAndWait, makeSandbox, ROOT, type Sandbox, waitFor } from './helpers.ts';
import { isAlive } from '../src/core/proc.ts';
import type { WebHost } from '../src/web/launch.ts';

const executable = path.join(ROOT, 'cli/dist/telepathy.mjs');
const idle = 450;
const watch = 175;

describe('automatic dashboard lifetime', () => {
  let sb: Sandbox;
  let env: Record<string, string>;
  let file: string;
  let owners: string;
  let bin: string;
  const children: ChildProcess[] = [];
  const host = (): WebHost | undefined => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return undefined; }
  };
  const count = () => fs.existsSync(owners) ? fs.readdirSync(owners).filter((n) => n.endsWith('.json')).length : 0;
  const ready = async (except?: number) => waitFor(() => {
    const running = host();
    return running && running.pid !== except && isAlive(running.pid) ? running : undefined;
  });
  const cli = (...args: string[]) => spawnSync(process.execPath, [executable, ...args], { env, encoding: 'utf8', timeout: 15_000 });
  const run = (...args: string[]) => {
    const res = cli(...args);
    assert.equal(res.status, 0, res.stderr || String(res.error ?? ''));
    return res.stdout.trim();
  };
  const start = (...args: string[]) => {
    const child = spawn(process.execPath, [executable, ...args], { env, stdio: ['pipe', 'ignore', 'ignore'] });
    children.push(child);
    return child;
  };
  const stop = async (child: ChildProcess) => {
    if (child.pid && child.exitCode === null && !child.signalCode) await killAndWait(child as ChildProcess & { pid: number });
  };
  const checkRunning = async (initial: WebHost) => {
    await delay(3 * idle);
    assert.equal(host()?.pid, initial.pid, 'no tabs or browser requests across multiple expiry intervals');
    assert.equal(host()?.port, initial.port);
    assert.equal(host()?.key === initial.key, true);
    assert.equal(isAlive(initial.pid), true);
  };
  const waitStopped = async (target: WebHost) => {
    await waitFor(() => !isAlive(target.pid) && !host());
  };

  beforeEach(async () => {
    sb = makeSandbox();
    delete sb.env.TELEPATHY_WEB_AUTOSTART;
    delete sb.env.TELEPATHY_DISABLED;
    const base = path.dirname(sb.home);
    bin = path.join(base, 'bin');
    fs.mkdirSync(bin);
    fs.mkdirSync(sb.env.HOME, { recursive: true });
    for (const opener of ['open', 'xdg-open']) {
      fs.writeFileSync(path.join(bin, opener), `#!/usr/bin/env node
const u = new URL(process.argv[2]);
require('node:fs').appendFileSync(process.env.TEST_OPENED, u.origin + u.pathname + '\\n');
`, { mode: 0o755 });
    }
    fs.writeFileSync(path.join(bin, 'opencode'), `#!/usr/bin/env node
process.env.FAKE_ARGV0='opencode';import(process.env.FAKE_HARNESS_FILE);
`, { mode: 0o755 });
    env = {
      ...sb.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, TEST_OPENED: path.join(base, 'opened'),
      TELEPATHY_WEB_IDLE_MS: String(idle), TELEPATHY_WEB_CHECK_MS: String(watch),
      TELEPATHY_BRIDGE_PORT: String(await freePort()), TELEPATHY_BRIDGE_MDNS: '0',
      TELEPATHY_TAILSCALE_BIN: '', TELEPATHY_LATEST_VERSION: '0.16.0',
      FAKE_HARNESS_FILE: path.join(ROOT, 'test/fixtures/fake-harness.mjs'), FAKE_ACP_AGENT: '1',
    };
    fs.mkdirSync(path.join(sb.home, 'bridge'), { recursive: true });
    fs.writeFileSync(path.join(sb.home, 'bridge/settings.json'), JSON.stringify({ lan: false, mdns: false, tailscale: false }));
    file = path.join(sb.home, 'web/server.json');
    owners = path.join(sb.home, 'web/owners');
  });

  afterEach(async () => {
    for (const child of children.splice(0)) await stop(child);
    if (fs.existsSync(path.join(sb.home, 'agents/opencode-live/state.json'))) cli('stop-agent', 'opencode:live');
    const before = host();
    if (before && isAlive(before.pid)) {
      cli('web', '--stop');
      await waitFor(() => !isAlive(before.pid));
    }
    sb.cleanup();
  });

  test('the bridge starts it quietly, the browser command reuses it and it can idle out after bridge exit', async () => {
    const bridge = start('bridge', 'run');
    const initial = await ready();
    assert.equal(fs.existsSync(env.TEST_OPENED), false);
    assert.equal(fs.statSync(file).mode & 0o077, 0);
    await checkRunning(initial);
    const status = run('status');
    assert.match(status, /dashboard: running locally/);
    assert.equal(status.includes(initial.key), false);
    assert.match(run('web'), /Opened Telepathy/);
    assert.equal(fs.readFileSync(env.TEST_OPENED, 'utf8').trim(), `http://127.0.0.1:${initial.port}/`);
    assert.equal(host()?.pid, initial.pid);
    await stop(bridge);
    await waitStopped(initial);
  });

  test('an explicit open upgrades a legacy dashboard on its existing URL, keeping agents and tabs connected', async () => {
    const bridge = start('bridge', 'run');
    const before = await ready();
    const legacy = { ...before };
    delete legacy.version;
    fs.writeFileSync(file, JSON.stringify(legacy));
    await delay(watch * 2);
    assert.equal(host()?.pid, before.pid, 'background startup leaves an existing server alone');
    const url = new URL(run('web', '--no-open'));
    const after = await ready(before.pid);
    assert.ok(after.version);
    assert.equal(after.port, before.port);
    assert.ok(before.key === after.key && url.hash.slice(1) === before.key);
    assert.ok(bridge.pid && isAlive(bridge.pid));
    assert.equal(fs.existsSync(env.TEST_OPENED), false);
    await checkRunning(after);
    await stop(bridge);
    await waitStopped(after);
  });

  test('concurrent plugin servers and a CLI agent share the server until the last process exits', async () => {
    const parent = fakeAgent();
    children.push(parent);
    const clients = await Promise.all(['qwen', 'kimi'].map((agent) =>
      connectServer(sb, agent as 'qwen' | 'kimi', parent.pid, ROOT, undefined, env)));
    try {
      const initial = await ready();
      await waitFor(() => count() === 2);
      await checkRunning(initial);
      run('start', 'opencode', '--name', 'live', 'Check the fixture');
      await waitFor(() => count() === 3);
      assert.equal(host()?.pid, initial.pid);
      assert.equal(fs.existsSync(env.TEST_OPENED), false);
      await Promise.all(clients.map((client) => client.close()));
      await checkRunning(initial);
      const direct = new URL(run('web', 'opencode:live', '--no-open'));
      assert.equal(direct.origin, `http://127.0.0.1:${initial.port}`);
      assert.match(direct.pathname, /^\/session\/[0-9a-f]{32}$/);
      run('stop-agent', 'live');
      await waitStopped(initial);
    } finally { await Promise.all(clients.map((client) => client.close())); }
  });

  test('explicit stop pauses automatic recovery until a manual open, and an unexpected kill recovers', async () => {
    const terminal = start('run', '--name', 'shell', 'opencode');
    const initial = await ready();
    await checkRunning(initial);
    process.kill(initial.pid, 'SIGKILL');
    const recovered = await ready(initial.pid);
    assert.equal(fs.existsSync(env.TEST_OPENED), false);
    assert.match(run('web', '--stop'), /Stopped/);
    await waitStopped(recovered);
    await delay(4 * watch);
    assert.equal(host(), undefined);
    assert.match(run('status'), /dashboard: paused/);
    assert.ok(terminal.pid && isAlive(terminal.pid));
    const reopened = new URL(run('web', '--no-open'));
    const again = await ready(recovered.pid);
    assert.equal(reopened.port, String(again.port));
    await checkRunning(again);
    await stop(terminal);
    await waitStopped(again);
  });

  test('a dead host and a reused PID cannot pin the dashboard', async () => {
    const terminal = start('run', '--headless', '--acp', '--name', 'box', 'opencode');
    const initial = await ready();
    await checkRunning(initial);
    fs.writeFileSync(path.join(owners, `${process.pid}-deadbeef.json`), JSON.stringify({ pid: process.pid, start: 'a previous process' }));
    terminal.kill('SIGKILL');
    await waitStopped(initial);
    assert.equal(count(), 0);
  });

  test('plain CLI inspection, disabled plugins and discovery probes do not autostart the web server', async () => {
    run('--version');
    run('--help');
    run('agents', '--device', 'local');
    run('list-options', 'opencode', '--device', 'local');
    assert.equal(host(), undefined);
    assert.equal(count(), 0);
    const mcp = start('mcp', '--agent', 'qwen');
    await ready();
    await stop(mcp);
    await waitFor(() => !host());
    env.TELEPATHY_DISABLED = '1';
    const off = start('mcp', '--agent', 'qwen');
    await waitFor(() => off.exitCode !== null);
    assert.equal(host(), undefined);
    assert.equal(fs.existsSync(env.TEST_OPENED), false);
  });

  test('an unavailable web directory never blocks agents and is retried when storage recovers', async () => {
    const dir = path.join(sb.home, 'web');
    fs.writeFileSync(dir, 'unavailable');
    const terminal = start('run', '--name', 'shell', 'opencode');
    await waitFor(() => JSON.parse(run('agents', '--json')).sessions.some((row: { address: string }) => row.address === 'opencode:shell'));
    assert.equal(host(), undefined);
    assert.match(run('send', 'opencode:shell', 'Keep working.'), /accepted/);
    fs.unlinkSync(dir);
    const recovered = await ready();
    await checkRunning(recovered);
    await stop(terminal);
    await waitStopped(recovered);
  });

  test('an existing pre-upgrade bridge can bring up the dashboard without a restart or new settings', async () => {
    env.TELEPATHY_WEB_AUTOSTART = '0';
    const bridge = start('bridge', 'run');
    const dir = path.join(sb.home, 'bridge');
    const readPid = () => {
      try { return JSON.parse(fs.readFileSync(path.join(dir, 'daemon.json'), 'utf8')).pid; }
      catch { return undefined; }
    };
    await waitFor(() => readPid() === bridge.pid);
    const settings = fs.statSync(path.join(dir, 'settings.json'));
    assert.equal(host(), undefined);
    delete env.TELEPATHY_WEB_AUTOSTART;
    run('bridge', 'start');
    const current = await ready();
    assert.equal(readPid(), bridge.pid);
    assert.equal(fs.statSync(path.join(dir, 'settings.json')).ino, settings.ino);
    assert.equal(count(), 0);
    await checkRunning(current);
    await stop(bridge);
    await waitStopped(current);
  });

  test('an existing 0.16.0 dashboard receives authenticated keepalives instead of being replaced', async () => {
    let pings = 0;
    const key = crypto.randomBytes(32).toString('hex');
    const old = http.createServer((req, res) => {
      const valid = req.method === 'POST' && req.url === '/api/ping' && req.headers.authorization === `Bearer ${key}`;
      if (valid) pings++;
      res.writeHead(valid ? 200 : 403);
      res.end('{}');
    });
    await new Promise<void>((resolve) => old.listen(0, '127.0.0.1', resolve));
    try {
      const address = old.address();
      assert.ok(address && typeof address !== 'string');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ pid: process.pid, port: address.port, key }));
      const child = start('mcp', '--agent', 'qwen');
      await waitFor(() => pings >= 2);
      assert.equal(host()?.pid, process.pid);
      assert.equal(fs.existsSync(env.TEST_OPENED), false);
      await stop(child);
    } finally {
      fs.rmSync(file, { force: true });
      old.close();
      old.closeAllConnections();
    }
  });

  test('multiple OpenCode projects in one plugin service hold a single registration', async () => {
    const driver = path.join(ROOT, 'test/fixtures/opencode2-driver.mjs');
    const plugin = path.join(ROOT, 'plugin/dist/opencode.mjs');
    const child = spawn(process.execPath, [driver, plugin, '/work/a', '/work/b'], { env, stdio: ['pipe', 'ignore', 'ignore'] });
    children.push(child);
    const current = await ready();
    await checkRunning(current);
    assert.equal(count(), 1);
    await stop(child);
    await waitStopped(current);
  });

});
