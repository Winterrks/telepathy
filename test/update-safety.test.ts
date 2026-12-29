import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { ROOT, makeSandbox } from './helpers.ts';

function put(file: string, value: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
}

const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));
const manifest = (version: string) => ({ name: 'telepathy', version });

async function profile(t: TestContext) {
  const sb = makeSandbox();
  const home = sb.env.HOME;
  const bin = path.join(home, 'bin');
  const global = path.join(home, 'lib/node_modules/telepathy-cli');
  const pkg = path.join(global, 'package.json');
  const state = path.join(sb.home, 'agents', 'codex-alive', 'state.json');
  const log = path.join(home, 'commands');
  const cli = path.join(ROOT, 'cli/dist/telepathy.mjs');
  const server = http.createServer((_req, res) => res.end(JSON.stringify({ version: '2.0.0' })));
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  t.after(() => { server.close(); sb.cleanup(); });
  const env = {
    ...sb.env, TELEPATHY_LATEST_VERSION: '2.0.0', TELEPATHY_AUTO_UPDATE: '1',
    TELEPATHY_NPM_REGISTRY: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
    PATH: [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter),
  };
  put(pkg, { name: 'telepathy-cli', version: '1.0.0', bin: { telepathy: 'dist/telepathy.mjs' } });
  put(path.join(global, 'dist/telepathy.mjs'), 'console.log("1.0.0");');
  put(state, { status: 'ready', peerId: 'original', sessionId: 'thread', pid: process.pid, address: 'codex:alive' });
  put(path.join(sb.home, 'bridge/device.json'), { id: 'my-device' });
  put(log, '');
  const command = (name: string, body: string) => {
    const file = path.join(bin, name);
    put(file, '#!/usr/bin/env node\n' + `
      const fs=require('node:fs'),path=require('node:path'),args=process.argv.slice(2);
      const put=${put.toString()};
      const home=process.env.HOME;
      const log=${JSON.stringify(log)};
      const state=${JSON.stringify(state)};
      if (args[0]==='root') { console.log(path.join(home,'lib/node_modules')); process.exit(0) }
      fs.appendFileSync(log,${JSON.stringify(name)}+' '+args.join(' ')+'\\n');
      ${body}`);
    fs.chmodSync(file, 0o755);
  };
  command('npm', `
    if (args[0]!=='install'||!args.includes('--prefix')) process.exit(2);
    const stage=args[args.indexOf('--prefix')+1];
    const dir=path.join(stage,process.platform==='win32'?'':'lib','node_modules','telepathy-cli');
    put(path.join(dir,'package.json'), {name:'telepathy-cli',version:'2.0.0',bin:{telepathy:'dist/telepathy.mjs'}});
    put(path.join(dir,'dist/telepathy.mjs'),process.env.BAD_CLI?'console.log("wrong");':'console.log("2.0.0");');
  `);
  const run = (args: string[], extra: Record<string, string> = {}) => new Promise<{ code: number | null; out: string }>((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd: home, env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (data) => out += data);
    child.stderr.on('data', (data) => out += data);
    child.on('close', (code) => resolve({ code, out }));
  });
  return { home, bin, sb, command, run, state, pkg, log: () => fs.readFileSync(log, 'utf8') };
}

for (const automatic of [false, true]) {
  test((automatic ? 'auto-update' : 'telepathy update') + ' verifies the CLI and all plugins, preserving live files and IDs', async (t) => {
    const w = await profile(t);
    const plugin = path.join(w.home, '.qwen/extensions/telepathy/qwen-extension.json');
    put(plugin, manifest('1.0.0'));
    w.command('qwen', `put(${JSON.stringify(plugin)}, {name:'telepathy', version:'2.0.0'});`);
    const parent = path.join(w.home, '.local/share/devin/cli/plugins/cache/test_telepathy_plugin');
    for (const version of ['0.9.0', '1.0.0']) {
      put(path.join(parent, version, '.devin-plugin/plugin.json'), manifest(version));
      put(path.join(parent, version, 'dist/agent.mjs'), version);
    }
    w.command('devin', `
      const dir=${JSON.stringify(parent)};
      fs.rmSync(dir,{recursive:true});
      put(path.join(dir,'2.0.0/.devin-plugin/plugin.json'),{name:'telepathy',version:'2.0.0'});
      put(path.join(dir,'2.0.0/dist/agent.mjs'),'new');
    `);
    const state = read(w.state);
    const result = await w.run(automatic ? ['--telepathy-auto-update'] : ['update']);
    const output = automatic ? fs.readFileSync(path.join(w.sb.home, 'auto-update.log'), 'utf8') : result.out;
    assert.equal(result.code, 0, output);
    assert.equal(read(w.pkg).version, '2.0.0', output);
    assert.equal(read(plugin).version, '2.0.0');
    for (const version of ['0.9.0', '1.0.0', '2.0.0']) {
      assert.equal(read(path.join(parent, version, '.devin-plugin/plugin.json')).version, version);
      assert.ok(fs.existsSync(path.join(parent, version, 'dist/agent.mjs')));
    }
    assert.deepEqual(read(w.state), state);
    assert.match(output, /Verified 1 running session with unchanged IDs/);
    assert.equal(fs.existsSync(path.join(w.sb.home,'auto-update.lock')), false);
  });
}

test('a damaged plugin rolls back, a no-op fails verification and the CLI still updates', async (t) => {
  const w = await profile(t);
  const a = path.join(w.home, '.qwen/extensions/telepathy');
  const b = path.join(w.home, '.copilot/installed-plugins/telepathy/telepathy/plugin.json');
  put(path.join(a, 'qwen-extension.json'), manifest('1.0.0'));
  put(path.join(a, 'plugin/dist/server.mjs'), 'still here');
  put(b, manifest('1.0.0'));
  w.command('qwen', `const d=${JSON.stringify(a)};fs.rmSync(d,{recursive:true});put(path.join(d,'qwen-extension.json'),{version:'2.0.0'});`);
  w.command('copilot', 'process.exit(0);');
  const r = await w.run(['update']);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /incomplete plugin/);
  assert.match(r.out, /found 1.0.0 after update/);
  assert.equal(read(path.join(a,'qwen-extension.json')).version,'1.0.0');
  assert.equal(fs.readFileSync(path.join(a,'plugin/dist/server.mjs'),'utf8'),'still here');
  assert.equal(read(b).version, '1.0.0');
  assert.equal(read(w.pkg).version, '2.0.0');
});

test('dry runs, another live updater and failed CLI verification leave the existing install alone', async (t) => {
  const w = await profile(t);
  const lock = path.join(w.sb.home,'auto-update.lock');
  const dry = await w.run(['update','--dry-run']);
  assert.equal(dry.code,0,dry.out);
  assert.match(dry.out,/telepathy-cli@2.0.0/);
  assert.equal(w.log(),'');
  put(lock,{pid:process.pid,at:'2020-01-01T00:00:00Z'});
  assert.equal((await w.run(['update'])).code,1);
  await w.run(['--telepathy-auto-update']);
  assert.equal(w.log(),'');
  assert.equal(read(lock).pid,process.pid);
  fs.rmSync(lock);
  const r = await w.run(['update'], { BAD_CLI:'1' });
  assert.equal(r.code,1,r.out);
  assert.match(r.out,/CLI version verification failed/);
  assert.equal(read(w.pkg).version,'1.0.0');
});

test('an identity change is reported without forging the old session or trying to resume it', async (t) => {
  const w = await profile(t);
  const file=path.join(w.home,'.qwen/extensions/telepathy/qwen-extension.json');
  put(file,manifest('1.0.0'));
  w.command('qwen', `put(${JSON.stringify(file)},{name:'telepathy',version:'2.0.0'});put(state,{...JSON.parse(fs.readFileSync(state)),sessionId:'changed'});`);
  const r=await w.run(['update']);
  assert.equal(r.code,1,r.out);
  assert.match(r.out,/changed identity during the update/);
  assert.equal(read(w.state).sessionId,'changed');
});

test('independent Cursor and Grok caches are checked separately from a Claude import', async (t) => {
  const w = await profile(t);
  const grok = path.join(w.home, '.grok/installed-plugins');
  const repo = path.join(grok, 'telepathy-plugin-cafe0000');
  const manifestPath = path.join(repo, 'plugin/.grok-plugin/plugin.json');
  const cursor = path.join(w.home, '.cursor/plugins/cache/telepathy/telepathy');
  put(path.join(grok, 'registry.json'), { repos: { plugin: { path: repo, plugins: { telepathy: {} } } } });
  put(manifestPath, manifest('1.0.0'));
  put(path.join(cursor, 'a'.repeat(40), '.cursor-plugin/plugin.json'), manifest('1.0.0'));
  put(path.join(w.home, '.cursor/plugins/marketplaces/example/plugin/.cursor-plugin/plugin.json'), manifest('0.1.0'));
  w.command('grok', `put(${JSON.stringify(manifestPath)}, {name: 'telepathy', version: '2.0.0'});`);
  w.command('cursor-agent', `put(${JSON.stringify(path.join(cursor, 'b'.repeat(40), '.cursor-plugin/plugin.json'))}, {name:'telepathy',version:'2.0.0'});`);
  const result = await w.run(['update']);
  assert.equal(result.code, 0, result.out);
  assert.match(w.log(), /grok plugin update telepathy/);
  assert.match(w.log(), /cursor-agent plugin marketplace update telepathy/);
  assert.equal(w.log().split('cursor-agent plugin').length, 2);
  assert.doesNotMatch(result.out, /0\.1\.0/);
});

test('a failed vendor command cannot leave a partial version or remove a live prior version', async (t) => {
  const w = await profile(t);
  const parent = path.join(w.home, '.local/share/devin/cli/plugins/cache/test_telepathy_plugin');
  put(path.join(parent, '1.0.0/.devin-plugin/plugin.json'), manifest('1.0.0'));
  put(path.join(parent, '1.0.0/dist/agent.mjs'), 'original');
  put(path.join(parent, 'unrelated/keep'), 'untouched');
  w.command('devin', `
    const root = ${JSON.stringify(parent)};
    fs.rmSync(path.join(root, '1.0.0'), { recursive: true });
    put(path.join(root, '2.0.0/.devin-plugin/plugin.json'), {name:'telepathy',version:'2.0.0'});
    process.exit(1);
  `);
  const result = await w.run(['update']);
  assert.equal(result.code, 1, result.out);
  assert.equal(fs.readFileSync(path.join(parent, '1.0.0/dist/agent.mjs'), 'utf8'), 'original');
  assert.equal(fs.readFileSync(path.join(parent, 'unrelated/keep'), 'utf8'), 'untouched');
  assert.equal(fs.existsSync(path.join(parent, '2.0.0')), false);
  assert.equal(read(w.pkg).version, '2.0.0');
});

test('update, setup and auto-update keep an ACP adapter current, and one that does not start leaves the old one', async (t) => {
  const w = await profile(t);
  const name = '@agentclientprotocol/claude-agent-acp';
  const dir = path.join(w.home, 'lib/node_modules', name);
  const adapter = (version: string) => {
    put(path.join(dir, 'package.json'), { name, version, bin: { 'claude-agent-acp': 'dist/index.js' } });
    put(path.join(dir, 'dist/index.js'), '#!/usr/bin/env node\n');
    fs.chmodSync(path.join(dir, 'dist/index.js'), 0o755);
  };
  adapter('1.0.0');
  fs.symlinkSync(path.join(dir, 'dist/index.js'), path.join(w.bin, 'claude-agent-acp'));
  put(w.pkg, { ...read(w.pkg), version: '2.0.0' });
  w.command('claude', '');
  w.command('npm', `
    const stage=args[args.indexOf('--prefix')+1];
    const dir=path.join(stage,process.platform==='win32'?'':'lib','node_modules',${JSON.stringify(name)});
    put(path.join(dir,'package.json'), {name:${JSON.stringify(name)},version:'2.0.0',bin:{'claude-agent-acp':process.env.MOVED?'index.js':'dist/index.js'}});
    put(path.join(dir,'dist/index.js'), process.env.BROKEN ? 'process.exit(1);'
      : 'process.stdin.on("data",()=>console.log(JSON.stringify({jsonrpc:"2.0",id:1,result:{protocolVersion:1}})));');
    fs.chmodSync(path.join(dir,'dist/index.js'), 0o755); // as npm does for a bin
  `);
  const installed = () => read(path.join(dir, 'package.json')).version;

  const dry = await w.run(['update', '--dry-run']);
  assert.match(dry.out, /Claude Code adapter: `npm install -g @agentclientprotocol\/claude-agent-acp@2\.0\.0` \(installed 1\.0\.0\)/);
  assert.equal(w.log(), '');

  const broken = await w.run(['update'], { BROKEN: '1' });
  assert.equal(broken.code, 1, broken.out);
  assert.match(broken.out, /Claude Code adapter: update failed \(the new version did not start\)/);
  const moved = await w.run(['update'], { MOVED: '1' });
  assert.match(moved.out, /changed its layout; run `npm install -g @agentclientprotocol\/claude-agent-acp@latest`/);
  assert.equal(installed(), '1.0.0');

  const updated = await w.run(['update']);
  assert.equal(updated.code, 0, updated.out);
  assert.match(updated.out, /Claude Code adapter: 1\.0\.0 → 2\.0\.0/);
  assert.equal(installed(), '2.0.0');
  assert.match((await w.run(['update'])).out, /Claude Code adapter: 2\.0\.0, current/);

  adapter('1.0.0');
  const setup = await w.run(['setup', '--only', 'claude', '--no-hooks']);
  assert.match(setup.out, /Claude Code adapter: 1\.0\.0 → 2\.0\.0/);
  assert.equal(installed(), '2.0.0');

  adapter('1.0.0');
  assert.equal((await w.run(['--telepathy-auto-update'])).code, 0);
  assert.equal(installed(), '2.0.0');
  assert.match(fs.readFileSync(path.join(w.sb.home, 'auto-update.log'), 'utf8'), /Claude Code adapter: 1\.0\.0 → 2\.0\.0/);
  assert.deepEqual(fs.readdirSync(path.dirname(dir)), ['claude-agent-acp']);
});
