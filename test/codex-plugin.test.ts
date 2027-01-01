import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { ROOT, makeSandbox } from './helpers.ts';

const CLI = path.join(ROOT, 'cli/dist/telepathy.mjs');
const THREAD = '019a0000-1111-7222-8333-444455556666';

function put(file: string, value: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
}

/** A Codex with telepathy `installed`, whose marketplace is `ref` or follows main. `releases` have a tag on GitHub. */
async function codex(t: TestContext, options: { installed: string; latest: string; ref?: string; releases: string[]; source?: string }) {
  const sb = makeSandbox();
  const home = sb.env.HOME;
  const bin = path.join(home, 'bin');
  const log = path.join(home, 'commands');
  const config = path.join(sb.codexHome, 'config.toml');
  const cache = path.join(sb.codexHome, 'plugins/cache/telepathy/telepathy');
  const server = http.createServer((req, res) => {
    const version = /^\/v(\d+\.\d+\.\d+)\/package\.json$/.exec(req.url ?? '')?.[1];
    if (!version || !options.releases.includes(version)) res.writeHead(404);
    res.end(JSON.stringify({ version }));
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  t.after(() => { server.close(); sb.cleanup(); });
  put(log, '');
  const section = (ref?: string) => `[marketplaces.telepathy]\nsource_type = "git"\nsource = "${options.source ?? 'https://github.com/Winterrks/telepathy.git'}"\n${ref ? `ref = "${ref}"\n` : ''}\n[plugins."telepathy@telepathy"]\nenabled = true\n`;
  put(config, section(options.ref));
  put(path.join(cache, options.installed, 'x'), '');
  put(path.join(bin, 'codex'), `#!/usr/bin/env node
    const fs=require('node:fs'),path=require('node:path'),args=process.argv.slice(2),config=${JSON.stringify(config)},cache=${JSON.stringify(cache)};
    if (args[0]==='app-server') process.exit(1);
    fs.appendFileSync(${JSON.stringify(log)},args.join(' ')+'\\n');
    const ref=args.includes('--ref')?args[args.indexOf('--ref')+1]:undefined;
    const install=(v)=>{fs.rmSync(cache,{recursive:true,force:true});fs.mkdirSync(path.join(cache,v),{recursive:true})};
    if (args[2]==='remove') fs.writeFileSync(config,'');
    if (args[2]==='add') { if (process.env.ADD_FAILS&&ref) { console.error('no network'); process.exit(1) }
      fs.writeFileSync(config,${JSON.stringify(section('REF'))}.replace('ref = "REF"\\n',ref?'ref = "'+ref+'"\\n':'')); }
    if (args[2]==='upgrade') install(${JSON.stringify(options.latest)});
    if (args[1]==='add') install((/ref = "v([^"]+)"/.exec(fs.readFileSync(config,'utf8'))||[])[1]||${JSON.stringify(options.latest)});
  `);
  fs.chmodSync(path.join(bin, 'codex'), 0o755);
  const env = {
    ...sb.env, TELEPATHY_LATEST_VERSION: options.latest, TELEPATHY_AUTO_UPDATE: '1',
    TELEPATHY_RAW_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    PATH: [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter),
  };
  const run = (args: string[], extra: Record<string, string> = {}) => new Promise<{ code: number | null; out: string }>((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd: home, env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (data) => (out += data));
    child.stderr.on('data', (data) => (out += data));
    child.on('close', (code) => resolve({ code, out }));
  });
  /** A session open in the ChatGPT app: a live process telepathy can't approve hooks in. */
  const openSession = (at = new Date()) => {
    const dir = path.join(sb.home, 'peers', `codex-${THREAD}`);
    const procStart = execFileSync('ps', ['-o', 'lstart=', '-p', String(process.pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }).trim().replace(/\s+/g, ' ');
    put(path.join(dir, 'session.json'), { pid: process.pid, procStart, sessionId: THREAD, cwd: '/work/shop', codexHome: sb.codexHome, source: 'hook', startedAt: at.toISOString(), updatedAt: at.toISOString() });
    put(path.join(dir, 'owners.json'), [{ pid: process.pid, procStart, at: at.toISOString() }]);
    return dir;
  };
  return {
    sb, run, openSession,
    versions: () => fs.readdirSync(cache),
    ref: () => /^ref = "([^"]+)"/m.exec(fs.readFileSync(config, 'utf8'))?.[1],
    source: () => /^source = /m.test(fs.readFileSync(config, 'utf8')),
    commands: () => fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean),
    waits: path.join(sb.home, 'codex-waits.json'),
  };
}

test('a Codex that follows main is set to the release it has, and an update moves it to the next one', async (t) => {
  const w = await codex(t, { installed: '1.0.0', latest: '1.0.0', releases: ['1.0.0'] });
  await w.run(['update']);
  assert.equal(w.ref(), 'v1.0.0');
  assert.deepEqual(w.commands(), ['plugin marketplace remove telepathy', 'plugin marketplace add Winterrks/telepathy --ref v1.0.0'], 'the installed files are not touched');
  await w.run(['update']);
  assert.equal(w.commands().length, 2, 'nothing left to do');

  const next = await codex(t, { installed: '1.0.0', latest: '1.1.0', ref: 'v1.0.0', releases: ['1.0.0', '1.1.0'] });
  assert.match((await next.run(['update', '--dry-run'])).out, /Codex: `codex plugin marketplace remove telepathy`, then `codex plugin marketplace add Winterrks\/telepathy --ref v1\.1\.0`, then `codex plugin add telepathy@telepathy`/);
  assert.match((await next.run(['update'])).out, /Codex: 1\.0\.0 → 1\.1\.0/);
  assert.equal(next.ref(), 'v1.1.0');
  assert.ok(next.versions().includes('1.1.0'));
});

for (const command of ['update', 'setup', '--telepathy-auto-update']) {
  test(`${command} leaves Codex's copy alone while a session it can't approve hooks in is open`, async (t) => {
    const w = await codex(t, { installed: '1.0.0', latest: '1.1.0', releases: ['1.0.0', '1.1.0'] });
    const session = w.openSession();
    const result = await w.run([command, ...(command === 'setup' ? ['--only', 'codex', '--no-hooks', '--no-adapters'] : [])]);
    const out = command.startsWith('--') ? fs.readFileSync(path.join(w.sb.home, 'auto-update.log'), 'utf8') : result.out;
    assert.match(out, /stays on 1\.0\.0 for now: updating it to 1\.1\.0 would delay messages to codex:shop\S*, open in the ChatGPT app/);
    assert.deepEqual(w.versions(), ['1.0.0']);
    assert.equal(w.ref(), 'v1.0.0', 'and Codex no longer replaces it by itself');
    assert.ok(fs.existsSync(w.waits));

    fs.rmSync(session, { recursive: true });
    await w.run(['update']);
    assert.ok(w.versions().includes('1.1.0'));
    assert.equal(fs.existsSync(w.waits), false);
  });
}

test('update --force moves it with a session open', async (t) => {
  const w = await codex(t, { installed: '1.0.0', latest: '1.1.0', releases: ['1.0.0', '1.1.0'] });
  w.openSession();
  assert.match((await w.run(['update'])).out, /or run `telepathy update --force` and restart the app afterwards/);
  assert.match((await w.run(['update', '--force'])).out, /Codex: 1\.0\.0 → 1\.1\.0/);
  assert.equal(w.ref(), 'v1.1.0');
  assert.equal(fs.existsSync(w.waits), false);
});

test('a session nobody used for a day does not hold the update, and none holds it for more than a week', async (t) => {
  const old = await codex(t, { installed: '1.0.0', latest: '1.1.0', releases: ['1.0.0', '1.1.0'] });
  old.openSession(new Date(Date.now() - 25 * 3600_000));
  await old.run(['update']);
  assert.ok(old.versions().includes('1.1.0'));

  const long = await codex(t, { installed: '1.0.0', latest: '1.1.0', releases: ['1.0.0', '1.1.0'] });
  long.openSession();
  put(long.waits, { since: new Date(Date.now() - 8 * 24 * 3600_000).toISOString() });
  await long.run(['update']);
  assert.ok(long.versions().includes('1.1.0'));
});

test('a failed move puts the marketplace back, a version without a release is not taken, and a fork is left alone', async (t) => {
  const offline = await codex(t, { installed: '1.0.0', latest: '1.1.0', releases: ['1.0.0', '1.1.0'] });
  const failed = await offline.run(['update'], { ADD_FAILS: '1' });
  assert.equal(failed.code, 1, failed.out);
  assert.match(failed.out, /no network/);
  assert.ok(offline.source());
  assert.equal(offline.ref(), undefined);
  assert.deepEqual(offline.versions(), ['1.0.0']);

  const early = await codex(t, { installed: '1.0.0', latest: '1.1.0', ref: 'v1.0.0', releases: ['1.0.0'] });
  const waiting = await early.run(['update']);
  assert.match(waiting.out, /stays on 1\.0\.0 for now: 1\.1\.0 is not on GitHub's release page yet/);
  assert.doesNotMatch(waiting.out, /Updating Codex… failed|Not updated: Codex[,.] /);
  assert.equal(early.ref(), 'v1.0.0');

  const fork = await codex(t, { installed: '1.0.0', latest: '1.0.0', releases: ['1.0.0'], source: 'https://github.com/someone/telepathy.git' });
  await fork.run(['update']);
  assert.deepEqual(fork.commands(), []);
});
