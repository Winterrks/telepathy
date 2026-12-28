import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { autoUpdateEnabled, runAutoUpdate, scheduleAutoUpdate } from '../src/auto-update.ts';
import { sendMessage } from '../src/core/deliver.ts';
import { installsInScope } from '../src/core/installs.ts';
import { configuredEnv, inboxDir, peerDir, stateDir } from '../src/core/paths.ts';
import { configuredStableName, isPeerAlive, listPeers, readPeer, registerPresence, registerSession, registerStableName, resolvePeer } from '../src/core/peers.ts';
import { clearProcessListCache, descendantPids, resolveCopilotPid } from '../src/core/proc.ts';
import { claimPluginSession, readHeadlessRecord } from '../src/headless/peer.ts';
import { FORWARDED_ENV } from '../src/mcp-env.ts';
import { advertisesStdioMcp } from '../src/acp/host.ts';
import { argvFlag } from '../src/core/argv.ts';
import { codexCandidateBins, queueIntoCodex } from '../src/core/codex-queue.ts';
import { explicitResume, parseRunArgs } from '../src/cli/run.ts';
import { describePeer } from '../src/core/listing.ts';
import { formatAsUserTurn, type Message, withdrawEverywhere, writeToInbox } from '../src/core/messages.ts';
import { ROOT, fakeAgent, killAndWait, makeSandbox, type Sandbox } from './helpers.ts';

const CLI = path.join(ROOT, 'src', 'cli.ts');
const FAKE = path.join(ROOT, 'test', 'fixtures', 'fake-harness.mjs');
const BIN_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'telepathy-bins-'));
const REAL_STATE = '/home/ubuntu/.telepathy';
const realStateBefore = fs.existsSync(REAL_STATE);

for (const name of ['claude', 'codex', 'opencode', 'kilo', 'agy', 'copilot', 'qwen', 'grok', 'devin', 'cursor-agent', 'kimi', 'claude-agent-acp', 'claude-code-acp', 'codex-acp', 'antigravity-acp']) {
  const file = path.join(BIN_DIR, name);
  fs.writeFileSync(file, `#!/usr/bin/env node\nprocess.env.FAKE_ARGV0 = ${JSON.stringify(name)};\nimport(process.env.FAKE_HARNESS_FILE);\n`);
  fs.chmodSync(file, 0o755);
}

interface World {
  sb: Sandbox;
  env: NodeJS.ProcessEnv;
  logFile: string;
  restore: () => void;
  readLog: () => {
    cmd?: string;
    args?: string[];
    event?: string;
    method?: string;
    line?: string;
    params?: unknown;
    result?: unknown;
    url?: string;
    body?: string;
    cwd?: string;
    name?: string;
    home?: string;
    pid?: number;
    pluginDirs?: string;
    claudeConfig?: string;
  }[];
}

function world(extra: NodeJS.ProcessEnv = {}): World {
  const sb = makeSandbox();
  fs.mkdirSync(sb.env.HOME, { recursive: true });
  const logFile = path.join(path.dirname(sb.home), 'harness.jsonl');
  fs.writeFileSync(logFile, '');
  const previous = {
    TELEPATHY_HOME: process.env.TELEPATHY_HOME,
    HOME: process.env.HOME,
    CODEX_HOME: process.env.CODEX_HOME,
    CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
    XDG_CACHE_HOME: process.env.XDG_CACHE_HOME,
    XDG_DATA_HOME: process.env.XDG_DATA_HOME,
    TELEPATHY_CONFIRM_WAIT: process.env.TELEPATHY_CONFIRM_WAIT,
    TELEPATHY_LATEST_VERSION: process.env.TELEPATHY_LATEST_VERSION,
  };
  process.env.TELEPATHY_HOME = sb.home;
  process.env.HOME = sb.env.HOME;
  process.env.CODEX_HOME = sb.codexHome;
  process.env.CLAUDE_CONFIG_DIR = sb.env.CLAUDE_CONFIG_DIR;
  process.env.XDG_CACHE_HOME = sb.env.XDG_CACHE_HOME;
  process.env.XDG_DATA_HOME = sb.env.XDG_DATA_HOME;
  process.env.TELEPATHY_LATEST_VERSION = '0.9.0';
  const env: NodeJS.ProcessEnv = {
    ...sb.env,
    PATH: `${BIN_DIR}${path.delimiter}${sb.env.PATH ?? ''}`,
    FAKE_HARNESS_LOG: logFile,
    FAKE_HARNESS_FILE: pathToFileURL(FAKE).href,
    TELEPATHY_LATEST_VERSION: '0.9.0',
    ...extra,
  };
  return {
    sb,
    env,
    logFile,
    readLog: () => {
      try {
        return fs
          .readFileSync(logFile, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as ReturnType<World['readLog']>[number]);
      } catch {
        return [];
      }
    },
    restore: () => {
      sb.cleanup();
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    },
  };
}

function plantClaude(sb: Sandbox): void {
  const dir = path.join(sb.env.CLAUDE_CONFIG_DIR, 'plugins');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'installed_plugins.json'),
    JSON.stringify({ plugins: { 'telepathy@telepathy': [{ version: '0.9.0', installPath: dir }] } }),
  );
}

function plantCodex(sb: Sandbox): void {
  fs.mkdirSync(path.join(sb.codexHome, 'plugins', 'cache', 'telepathy', 'telepathy', '0.9.0'), { recursive: true });
}

function copilotMcpFile(log: ReturnType<World['readLog']>): {
  type?: string;
  command?: string;
  args?: string[];
  tools?: string[];
  env?: Record<string, string>;
} {
  const started = log.find((entry) => entry.event === 'start' && entry.cmd === 'copilot');
  const args = started?.args ?? [];
  const at = args.indexOf('--additional-mcp-config');
  assert.ok(at >= 0, args.join(' '));
  const spec = args[at + 1] ?? '';
  assert.equal(spec.startsWith('@'), true, spec);
  const body = JSON.parse(fs.readFileSync(spec.slice(1), 'utf8')) as {
    mcpServers?: { telepathy?: { type?: string; command?: string; args?: string[]; tools?: string[]; env?: Record<string, string> } };
  };
  const server = body.mcpServers?.telepathy;
  assert.ok(server);
  return server;
}

function plantCopilot(home: string): void {
  const dir = path.join(home, '.copilot', 'installed-plugins', 'telepathy', 'telepathy', '.github', 'plugin');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({ name: 'telepathy', version: '0.9.0' }));
}

function run(args: string[], env: NodeJS.ProcessEnv, cwd?: string) {
  return spawnSync(process.execPath, [CLI, ...args], { env, cwd, encoding: 'utf8' });
}

function spawnCli(args: string[], env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, [CLI, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (chunk) => (out += chunk));
  child.stderr.on('data', (chunk) => (err += chunk));
  const done = new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    child.on('exit', (code) => resolve({ code, out, err }));
  });
  return { child, done, out: () => out, err: () => err };
}

async function waitFor<T>(fn: () => T | undefined | false, ms = 20_000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() - start > ms) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
}

async function stop(env: NodeJS.ProcessEnv, name: string, done: Promise<unknown>, child: { kill: (signal?: NodeJS.Signals) => boolean }) {
  const stopped = run(['stop', name], env);
  const result = await Promise.race([
    done,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`stop hung: ${stopped.stderr}`)), 4000)),
  ]).catch((err) => {
    child.kill('SIGKILL');
    throw err;
  });
  return { stopped, result };
}

function sender() {
  registerSession('claude', process.pid, { sessionId: 'sender-1', cwd: '/work/sender', source: 'hook' });
  const self = readPeer('claude-sender-1');
  if (!self) throw new Error('sender peer missing');
  return self;
}

function confirmEnv(): void {
  process.env.TELEPATHY_CONFIRM_WAIT = '1';
  process.env.TELEPATHY_CONFIRM_ABORT_MS = '2000';
  process.env.TELEPATHY_CONFIRM_GRACE_MS = '200';
  process.env.TELEPATHY_CONFIRM_POLL_MS = '30';
}

test('parseRunArgs keeps harness flags after the agent', () => {
  const parsed = parseRunArgs(['--headless', '--install', '--name', 'box', 'claude', '--resume', 'abc']);
  assert.equal(parsed.headless, true);
  assert.equal(parsed.install, true);
  assert.equal(parsed.name, 'box');
  assert.equal(parsed.agent, 'claude');
  assert.deepEqual(parsed.userArgs, ['--resume', 'abc']);
  assert.equal(parseRunArgs(['claude']).install, false);
  const after = parseRunArgs(['--headless', 'claude', '--name', 'box', '--cwd', '/tmp', 'extra']);
  assert.equal(after.name, 'box');
  assert.equal(after.cwd, '/tmp');
  assert.deepEqual(after.userArgs, ['extra']);
  assert.equal(explicitResume(['--resume', 'sess-explicit']), 'sess-explicit');
  assert.equal(explicitResume(['--resume=sess-explicit']), 'sess-explicit');
  assert.equal(explicitResume(['-r', 'sess-explicit']), 'sess-explicit');
  assert.equal(explicitResume(['--resume']), undefined);
  assert.equal(explicitResume(['--resume', '--acp']), undefined);
});

test('help, version, list, and an unknown agent', () => {
  const w = world();
  try {
    const help = run(['--help'], w.env);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /telepathy run/);
    assert.match(help.stdout, /--headless/);
    const version = run(['--version'], w.env);
    assert.equal(version.stdout.trim(), '0.0.0-dev');
    const list = run(['run', '--list'], w.env);
    assert.equal(list.status, 0);
    assert.match(list.stdout, /antigravity\s+acp\s+agy acp/);
    assert.match(list.stdout, /grok\s+acp\s+grok agent stdio/);
    assert.match(list.stdout, /hermes\s+passthrough/);
    assert.match(list.stdout, /headless: antigravity/);
    assert.match(list.stdout, /agy is an alias/);
    assert.doesNotMatch(list.stdout, /gemini/);
    assert.match(list.stdout, /headless: claude/);
    assert.match(list.stdout, /claude-agent-acp/);
    assert.doesNotMatch(list.stdout, /turn\.;/);
    const unknown = run(['run', 'not-an-agent'], w.env);
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /Unknown agent/);
  } finally {
    w.restore();
  }
});

test('--tui execs the vendor CLI with its arguments, cwd, exit code, and a delivery note', () => {
  const w = world();
  plantClaude(w.sb);
  try {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-cwd-'));
    const result = run(['run', '--tui', '--cwd', cwd, 'claude', '--', '--resume', 'sess'], { ...w.env, FAKE_EXIT_CODE: '4' });
    assert.equal(result.status, 4);
    const start = w.readLog().find((entry) => entry.event === 'start' && entry.args?.includes('--resume'));
    assert.ok(start);
    assert.equal(fs.realpathSync(start.cwd ?? ''), fs.realpathSync(cwd));
    assert.deepEqual(start?.args, ['--resume', 'sess']);
    const grok = run(['run', '--tui', 'grok'], w.env);
    assert.equal(grok.status, 0);
    assert.match(grok.stderr, /Grok wakes an idle session only after/);
    const qwen = run(['run', '--tui', 'qwen'], w.env);
    assert.match(qwen.stderr, /Qwen Code cannot wake/);
  } finally {
    w.restore();
  }
});

test('SIGTERM is forwarded to the vendor process', async () => {
  const w = world();
  plantClaude(w.sb);
  const launched = spawnCli(['run', '--tui', 'claude', '--', '--sleep'], w.env);
  try {
    await waitFor(() => w.readLog().some((entry) => entry.args?.includes('--sleep')));
    process.kill(launched.child.pid as number, 'SIGTERM');
    const result = await launched.done;
    assert.equal(result.code, 0);
  } finally {
    if (launched.child.exitCode === null) launched.child.kill('SIGKILL');
    w.restore();
  }
});

test('install --dry-run prints official commands and does not run them', () => {
  const w = world();
  try {
    const result = run(['install', '--dry-run', '--only', 'claude,kimi'], w.env);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /claude plugin marketplace add Winterrks\/telepathy/);
    assert.match(result.stdout, /plugin install telepathy@telepathy/);
    assert.match(result.stdout, /\/plugins install/);
    assert.doesNotMatch(result.stdout, /OpenCode|Antigravity|Copilot/);
    assert.equal(w.readLog().length, 0);
    const equals = run(['install', '--dry-run', '--only=kilo'], w.env);
    assert.match(equals.stdout, /kilo\.json/);
    assert.doesNotMatch(equals.stdout, /claude plugin/);
    const bad = run(['install', '--only', 'nope'], w.env);
    assert.equal(bad.status, 1);
  } finally {
    w.restore();
  }
});

test('status and config stay inside TELEPATHY_HOME', async () => {
  const w = world();
  try {
    const status = run(['status'], w.env);
    assert.equal(status.status, 0);
    assert.match(status.stdout, /latest on GitHub: 0\.9\.0/);
    assert.match(status.stdout, new RegExp(w.sb.home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    const doctor = run(['doctor'], w.env);
    assert.match(doctor.stdout, /Harness CLIs on PATH/);
    assert.match(doctor.stdout, /Claude Code: claude/);
    const off = run(['config', 'auto-update', 'off'], w.env);
    assert.equal(off.status, 0);
    assert.equal(JSON.parse(fs.readFileSync(path.join(w.sb.home, 'config.json'), 'utf8')).autoUpdate, false);
    process.env.TELEPATHY_AUTO_UPDATE = '1';
    process.env.TELEPATHY_LATEST_VERSION = '0.9.0';
    await runAutoUpdate();
    assert.ok(fs.existsSync(path.join(w.sb.home, 'auto-update.json')));
    const marker = path.join(path.dirname(w.sb.home), 'marker');
    const stub = path.join(path.dirname(w.sb.home), 'stub.mjs');
    fs.writeFileSync(stub, `import fs from 'node:fs'; fs.writeFileSync(process.env.MARKER, 'yes');\n`);
    process.env.TELEPATHY_AUTO_UPDATE_ENTRY = stub;
    process.env.MARKER = marker;
    scheduleAutoUpdate('test');
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(fs.existsSync(marker), false);
    fs.rmSync(path.join(w.sb.home, 'auto-update.json'), { force: true });
    scheduleAutoUpdate('test');
    await waitFor(() => (fs.existsSync(marker) ? true : undefined));
    assert.equal(autoUpdateEnabled(), true);
  } finally {
    delete process.env.MARKER;
    delete process.env.TELEPATHY_AUTO_UPDATE_ENTRY;
    w.restore();
  }
});

test('headless claude stays reachable, confirms, resumes, and is offline after stop', async () => {
  const w = world();
  confirmEnv();
  const launched = spawnCli(['run', '--headless', '--name', 'box', 'claude'], w.env);
  try {
    await waitFor(() => (launched.err().includes('is up') ? true : undefined));
    await waitFor(() => (readHeadlessRecord('claude', 'box')?.harnessSessionId === 'sess-claude-1' ? true : undefined));
    const record = readHeadlessRecord('claude', 'box');
    assert.ok(record);
    assert.match(fs.readFileSync(record.logFile, 'utf8'), /session_id/);
    assert.doesNotMatch(launched.out(), /session_id/);
    const self = sender();
    const sent = await sendMessage(self, 'claude:box', 'hello from the test');
    assert.equal(sent.ok, true, sent.ok ? '' : sent.error);
    assert.ok(w.readLog().some((entry) => entry.event === 'stdin' && entry.line?.includes('telepathy-id:')));
    const transcript = path.join(w.sb.home, 'peers', 'claude-h-box', 'delivery-transcript.jsonl');
    assert.match(fs.readFileSync(transcript, 'utf8'), /telepathy-id:/);
    await stop(w.env, 'box', launched.done, launched.child);
    const started = Date.now();
    const late = await sendMessage(self, 'claude:box', 'too late');
    // Offline fails immediately. 15s is still far under the 100s confirm abort, and holds up when the machine is busy.
    assert.ok(Date.now() - started < 15_000, `offline send took ${Date.now() - started}ms`);
    assert.equal(late.ok, false);
    if (!late.ok) assert.match(late.error, /offline[\s\S]*Nothing was left in its inbox/);
    assert.equal(fs.existsSync(inboxDir('claude-h-box')) ? fs.readdirSync(inboxDir('claude-h-box')).length : 0, 0);
    const again = spawnCli(['run', '--headless', '--name', 'box', 'claude'], w.env);
    try {
      await waitFor(() => (w.readLog().some((entry) => entry.args?.includes('--resume') && entry.args?.includes('sess-claude-1')) ? true : undefined));
      const listed = run(['ps'], w.env);
      assert.match(listed.stdout, /box\tclaude\tclaude-h-box/);
    } finally {
      await stop(w.env, 'claude:box', again.done, again.child);
    }
  } finally {
    if (launched.child.exitCode === null) launched.child.kill('SIGKILL');
    w.restore();
  }
});

test('headless codex uses app-server turns and is offline once the supervisor exits', async () => {
  const w = world();
  fs.mkdirSync(path.join(w.sb.codexHome, 'thread-writer-locks'), { recursive: true });
  confirmEnv();
  const launched = spawnCli(['run', '--headless', '--name', 'thread', 'codex'], w.env);
  try {
    await waitFor(() => (launched.err().includes('is up') ? true : undefined));
    const self = sender();
    const sent = await sendMessage(self, 'codex:thread', 'steer this');
    assert.equal(sent.ok, true, sent.ok ? '' : sent.error);
    assert.ok(w.readLog().some((entry) => entry.method === 'thread/start'));
    assert.ok(w.readLog().some((entry) => entry.method === 'turn/start' && JSON.stringify(entry.params).includes('telepathy-id:')));
    await stop(w.env, 'thread', launched.done, launched.child);
    const late = await sendMessage(self, 'codex:thread', 'after');
    assert.equal(late.ok, false);
    if (!late.ok) assert.match(late.error, /Nothing was left in its inbox/);
    const again = spawnCli(['run', '--headless', '--name', 'thread', 'codex'], w.env);
    try {
      await waitFor(() => (w.readLog().some((entry) => entry.method === 'thread/resume') ? true : undefined));
      // thread/resume is logged while the plane is still opening. The headless record is written
      // just before "is up", and stop before that record exists finds no peer.
      await waitFor(() => (again.err().includes('is up') ? true : undefined));
    } finally {
      await stop(w.env, 'codex:thread', again.done, again.child);
    }
  } finally {
    if (launched.child.exitCode === null) launched.child.kill('SIGKILL');
    w.restore();
  }
});

test('headless opencode prompts the served session', async () => {
  const w = world();
  confirmEnv();
  const launched = spawnCli(['run', '--headless', '--name', 'serve', 'opencode'], w.env);
  try {
    await waitFor(() => (launched.err().includes('is up') ? true : undefined));
    const self = sender();
    const sent = await sendMessage(self, 'opencode:serve', 'via http');
    assert.equal(sent.ok, true, sent.ok ? '' : sent.error);
    assert.ok(w.readLog().some((entry) => entry.event === 'http' && entry.url?.endsWith('/prompt') && entry.body?.includes('telepathy-id:')));
  } finally {
    await stop(w.env, 'serve', launched.done, launched.child).catch(() => launched.child.kill('SIGKILL'));
    w.restore();
  }
});

test('argvFlag does not treat argv[0] as a missing flag', () => {
  assert.equal(argvFlag(['mcp', '--agent', 'copilot'], '--name'), undefined);
  assert.equal(argvFlag(['mcp', '--name'], '--name'), undefined);
  assert.equal(argvFlag(['mcp', '--name', '--agent'], '--name'), undefined);
  assert.equal(argvFlag(['mcp', '--name', 'gem'], '--name'), 'gem');
  assert.equal(argvFlag(['--agent', 'copilot'], '--agent'), 'copilot');
});

test('telepathy mcp without --name does not keep the stable name mcp', async () => {
  const w = world();
  const agent = fakeAgent();
  const id = `copilot-${agent.pid}`;
  const dir = path.join(w.sb.home, 'peers', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'identity.json'), JSON.stringify({ name: 'mcp', pid: 1 }));
  const env: NodeJS.ProcessEnv = { ...w.env, TELEPATHY_AGENT_PID: String(agent.pid) };
  delete env.TELEPATHY_NAME;
  const child = spawn(process.execPath, [CLI, 'mcp', '--agent', 'copilot'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  try {
    await waitFor(() => (fs.existsSync(path.join(dir, 'presence.json')) ? true : undefined));
    assert.equal(fs.existsSync(path.join(dir, 'identity.json')), false);
    const peer = readPeer(id);
    assert.equal(peer?.stableName, undefined);
    assert.notEqual(peer?.name, 'mcp');
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
    await killAndWait(agent);
    w.restore();
  }
});

test('a sandbox does not exec a codex binary outside the temp dir', async () => {
  const w = world();
  // world() points HOME at the sandbox, and that directory is under the temp dir. The machine home is not.
  const outside = fs.mkdtempSync(path.join(os.userInfo().homedir, 'tp-codex-leak-'));
  const marker = path.join(outside, 'wrote');
  const binDir = path.join(outside, 'bin');
  fs.mkdirSync(binDir);
  fs.writeFileSync(
    path.join(binDir, 'codex'),
    `#!${process.execPath}\nrequire('fs').writeFileSync(process.env.MARKER, 'yes');\n`,
  );
  fs.chmodSync(path.join(binDir, 'codex'), 0o755);
  const prevBin = process.env.TELEPATHY_CODEX_BIN;
  const prevPath = process.env.PATH;
  delete process.env.TELEPATHY_CODEX_BIN;
  process.env.PATH = binDir;
  process.env.MARKER = marker;
  process.env.CODEX_HOME = w.sb.codexHome;
  process.env.TELEPATHY_HOME = w.sb.home;
  process.env.TELEPATHY_SANDBOX = '1';
  try {
    assert.equal(codexCandidateBins().some((bin) => bin.includes('homebrew') || bin.includes('/usr/local/')), false);
    await assert.rejects(() => queueIntoCodex('thread-1', 'hi', w.sb.codexHome), /test sandbox/);
    assert.equal(fs.existsSync(marker), false);
  } finally {
    if (prevBin === undefined) delete process.env.TELEPATHY_CODEX_BIN;
    else process.env.TELEPATHY_CODEX_BIN = prevBin;
    if (prevPath === undefined) delete process.env.PATH;
    else process.env.PATH = prevPath;
    delete process.env.MARKER;
    fs.rmSync(outside, { recursive: true, force: true });
    w.restore();
  }
});

test('headless ACP adds telepathy only when that harness has no install, and confirms on an early update', async () => {
  const w = world({ FAKE_ACP_HOLD_MS: '20000', GH_TOKEN: 'should-not-be-on-disk', AWS_SECRET_ACCESS_KEY: 'also-secret' });
  confirmEnv();
  const launched = spawnCli(['run', '--headless', '--name', 'gem', 'copilot'], w.env);
  try {
    await waitFor(() => (w.readLog().some((entry) => entry.method === 'session/new') ? true : undefined));
    const created = w.readLog().find((entry) => entry.method === 'session/new');
    const servers = (created?.params as { mcpServers?: unknown[] })?.mcpServers;
    assert.deepEqual(servers ?? [], []);
    assert.equal(w.readLog().some((entry) => entry.event === 'reject-mcp'), false);
    const server = copilotMcpFile(w.readLog());
    assert.equal(server.type, 'local');
    assert.equal(server.command, process.execPath);
    assert.ok(server.args?.includes('--agent'));
    assert.deepEqual(server.tools, ['*']);
    assert.equal(typeof server.env?.HOME, 'string');
    assert.equal(typeof server.env?.PATH, 'string');
    assert.equal(typeof server.env?.TELEPATHY_HOME, 'string');
    assert.equal(server.env?.GH_TOKEN, undefined);
    assert.equal(server.env?.AWS_SECRET_ACCESS_KEY, undefined);
    // Listed only once it is up, a moment after session/new.
    await waitFor(() => (launched.err().includes('is up') ? true : undefined));
    const self = sender();
    const started = Date.now();
    const sent = await sendMessage(self, 'copilot:gem', 'early update');
    assert.equal(sent.ok, true, sent.ok ? '' : sent.error);
    // The turn is held for 20s. Confirming on the early update finishes well under that, and under the 100s window.
    assert.ok(Date.now() - started < 15_000, `confirm took ${Date.now() - started}ms`);
  } finally {
    await stop(w.env, 'gem', launched.done, launched.child).catch(() => launched.child.kill('SIGKILL'));
    w.restore();
  }
});

test('a failed headless send drops an ACP prompt that is still queued', async () => {
  const w = world({ FAKE_ACP_HOLD_MS: '4000' });
  confirmEnv();
  const launched = spawnCli(['run', '--headless', '--name', 'gem', 'copilot'], w.env);
  try {
    await waitFor(() => (launched.err().includes('is up') ? true : undefined));
    const self = sender();
    const first = await sendMessage(self, 'copilot:gem', 'first turn');
    assert.equal(first.ok, true, first.ok ? '' : first.error);
    const second = await sendMessage(self, 'copilot:gem', 'queued turn');
    assert.equal(second.ok, false);
    if (!second.ok) assert.match(second.error, /Message failed/);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const prompts = w.readLog().filter((entry) => entry.method === 'session/prompt');
    assert.equal(prompts.length, 1);
    assert.match(JSON.stringify(prompts[0]?.params), /first turn/);
    assert.equal(JSON.stringify(w.readLog()).includes('queued turn'), false);
    const record = readHeadlessRecord('copilot', 'gem');
    assert.ok(record);
    const dir = inboxDir(record.peerId);
    assert.equal(fs.existsSync(dir) ? fs.readdirSync(dir).length : 0, 0);
  } finally {
    await stop(w.env, 'gem', launched.done, launched.child).catch(() => launched.child.kill('SIGKILL'));
    w.restore();
  }
});

test('a local Copilot marketplace does not start MCP, so the host injects the server once', async () => {
  const w = world();
  const home = w.env.HOME as string;
  const plugin = path.join(home, 'dev-plugin');
  fs.mkdirSync(path.join(plugin, '.github', 'plugin'), { recursive: true });
  fs.writeFileSync(path.join(plugin, '.github', 'plugin', 'plugin.json'), JSON.stringify({ name: 'telepathy', version: '0.9.0' }));
  const copilotDir = path.join(home, '.copilot');
  fs.mkdirSync(copilotDir, { recursive: true });
  fs.writeFileSync(
    path.join(copilotDir, 'settings.json'),
    JSON.stringify({ extraKnownMarketplaces: { local: { source: { source: 'directory', path: plugin } } } }),
  );
  const launched = spawnCli(['run', '--headless', '--name', 'gem', 'copilot'], w.env);
  try {
    await waitFor(() => (w.readLog().some((entry) => entry.method === 'session/new') ? true : undefined));
    const created = w.readLog().find((entry) => entry.method === 'session/new');
    const servers = (created?.params as { mcpServers?: unknown[] })?.mcpServers;
    assert.deepEqual(servers ?? [], []);
    assert.equal(w.readLog().some((entry) => entry.event === 'reject-mcp'), false);
    const server = copilotMcpFile(w.readLog());
    assert.equal(server.type, 'local');
    assert.equal(server.command, process.execPath);
    assert.deepEqual(server.tools, ['*']);
    assert.equal(server.env?.TELEPATHY_NAME, 'gem');
    const started = w.readLog().find((entry) => entry.event === 'start' && entry.cmd === 'copilot');
    assert.equal(started?.name, 'gem');
    assert.equal(fs.existsSync(path.join(w.sb.home, 'peers', 'copilot-h-gem', 'hosted.json')), false);
  } finally {
    if (launched.child.exitCode === null) launched.child.kill('SIGKILL');
    w.restore();
  }
});

test('advertisesStdioMcp follows initialize mcpCapabilities', () => {
  assert.equal(advertisesStdioMcp({ agentCapabilities: { mcpCapabilities: { http: true, sse: true } } }), false);
  assert.equal(advertisesStdioMcp({ agentCapabilities: { mcpCapabilities: { stdio: true } } }), true);
  assert.equal(advertisesStdioMcp({ agentCapabilities: { mcpCapabilities: { local: true } } }), true);
  assert.equal(advertisesStdioMcp({ mcpCapabilities: ['http', 'sse'] }), false);
  assert.equal(advertisesStdioMcp({ mcpCapabilities: ['stdio'] }), true);
  assert.equal(advertisesStdioMcp({}), false);
  assert.equal(advertisesStdioMcp(undefined), false);
});

test('an ACP agent that advertises stdio receives telepathy on session/new', async () => {
  const w = world();
  const launched = spawnCli(['run', '--headless', '--name', 'gem', 'qwen'], w.env);
  try {
    await waitFor(() => (w.readLog().some((entry) => entry.method === 'session/new') ? true : undefined));
    const created = w.readLog().find((entry) => entry.method === 'session/new');
    const servers = (created?.params as { mcpServers?: { name?: string; type?: string }[] })?.mcpServers ?? [];
    assert.equal(servers.some((server) => server.name === 'telepathy' && server.type === 'stdio'), true);
    assert.equal(w.readLog().some((entry) => entry.event === 'reject-mcp'), false);
    const started = w.readLog().find((entry) => entry.event === 'start' && entry.cmd === 'qwen');
    assert.equal(started?.args?.includes('--additional-mcp-config'), false);
  } finally {
    if (launched.child.exitCode === null) launched.child.kill('SIGKILL');
    w.restore();
  }
});

test('an ACP agent that does not advertise stdio gets no server and says tools are unavailable', async () => {
  const w = world({ FAKE_ACP_NO_STDIO: '1' });
  const launched = spawnCli(['run', '--headless', '--name', 'gem', 'qwen'], w.env);
  try {
    await waitFor(() => (launched.out().includes('no telepathy tools') ? true : undefined));
    const created = w.readLog().find((entry) => entry.method === 'session/new');
    const servers = (created?.params as { mcpServers?: unknown[] })?.mcpServers;
    assert.deepEqual(servers ?? [], []);
    assert.equal(w.readLog().some((entry) => entry.event === 'reject-mcp'), false);
    const started = w.readLog().find((entry) => entry.event === 'start' && entry.cmd === 'qwen');
    assert.equal(started?.args?.includes('--additional-mcp-config'), false);
    assert.match(launched.out(), /does not accept stdio MCP servers/);
  } finally {
    if (launched.child.exitCode === null) launched.child.kill('SIGKILL');
    w.restore();
  }
});

test('an installed ACP harness gets an empty mcpServers list', async () => {
  const w = world();
  plantCopilot(w.env.HOME as string);
  const launched = spawnCli(['run', '--headless', '--name', 'gem', 'copilot'], w.env);
  try {
    await waitFor(() => (w.readLog().some((entry) => entry.method === 'session/new') ? true : undefined));
    const created = w.readLog().find((entry) => entry.method === 'session/new');
    const servers = (created?.params as { mcpServers?: unknown[] })?.mcpServers;
    assert.deepEqual(servers, []);
    const started = w.readLog().find((entry) => entry.event === 'start' && entry.cmd === 'copilot');
    assert.equal(started?.args?.includes('--additional-mcp-config'), false);
    assert.equal(started?.name, 'gem');
    assert.equal(fs.existsSync(path.join(w.sb.home, 'peers', 'copilot-h-gem', 'hosted.json')), false);
  } finally {
    await stop(w.env, 'gem', launched.done, launched.child).catch(() => launched.child.kill('SIGKILL'));
    w.restore();
  }
});

test('a headless permission names the tool and is not described as allow once', async () => {
  const w = world({ FAKE_ACP_PERMISSION: '1' });
  confirmEnv();
  const launched = spawnCli(['run', '--headless', '--name', 'perm', 'copilot'], w.env);
  try {
    await waitFor(() => (launched.err().includes('is up') ? true : undefined));
    const self = sender();
    const sent = await sendMessage(self, 'copilot:perm', 'needs a yes');
    assert.equal(sent.ok, true, sent.ok ? '' : sent.error);
    await waitFor(() => (launched.out().includes('shell') ? true : undefined));
    assert.match(launched.out(), /shell/);
    assert.match(launched.out(), /ls/);
    assert.match(launched.out(), /allow every permission/);
    assert.doesNotMatch(launched.out(), /allow once/);
    await waitFor(() => (JSON.stringify(w.readLog()).includes('"outcome":"cancelled"') ? true : undefined));
  } finally {
    await stop(w.env, 'perm', launched.done, launched.child).catch(() => launched.child.kill('SIGKILL'));
    w.restore();
  }
});

test('TELEPATHY_HEADLESS_APPROVE allows every permission, not one', async () => {
  const w = world({ FAKE_ACP_PERMISSION: '1', TELEPATHY_HEADLESS_APPROVE: '1' });
  confirmEnv();
  const launched = spawnCli(['run', '--headless', '--name', 'perm', 'copilot'], w.env);
  try {
    await waitFor(() => (launched.err().includes('is up') ? true : undefined));
    const self = sender();
    const sent = await sendMessage(self, 'copilot:perm', 'allowed');
    assert.equal(sent.ok, true, sent.ok ? '' : sent.error);
    await waitFor(() => (launched.out().includes('allows every permission') ? true : undefined));
    assert.match(launched.out(), /shell/);
    assert.match(launched.out(), /allows every permission/);
    assert.doesNotMatch(launched.out(), /allow once/);
    await waitFor(() => (JSON.stringify(w.readLog()).includes('"outcome":"selected"') ? true : undefined));
  } finally {
    await stop(w.env, 'perm', launched.done, launched.child).catch(() => launched.child.kill('SIGKILL'));
    w.restore();
  }
});

test('interactive ACP takes a stdin prompt and exits when stdin closes', async () => {
  const w = world();
  const launched = spawnCli(['run', 'copilot'], w.env);
  try {
    await waitFor(() => (launched.out().includes('session ') ? true : undefined));
    launched.child.stdin.write('hello interactive\n');
    await waitFor(() =>
      w.readLog().some((entry) => entry.method === 'session/prompt' && JSON.stringify(entry.params).includes('hello interactive')) ? true : undefined,
    );
    launched.child.stdin.end();
    const result = await launched.done;
    assert.equal(result.code, 0);
  } finally {
    if (launched.child.exitCode === null) launched.child.kill('SIGKILL');
    w.restore();
  }
});

test('run starts every harness with an ACP mode under the ACP host', async () => {
  const w = world();
  try {
    for (const [agent, cmd, args] of [
      ['opencode', 'opencode', ['acp']],
      ['kilo', 'kilo', ['acp']],
      ['grok', 'grok', ['agent', 'stdio']],
      ['devin', 'devin', ['acp']],
      ['cursor', 'cursor-agent', ['acp']],
      ['kimi', 'kimi', ['acp']],
      ['qwen', 'qwen', ['--acp']],
      ['claude', 'claude-agent-acp', []],
    ] as const) {
      const launched = spawnCli(['run', agent], w.env);
      try {
        await waitFor(() =>
          w.readLog().some((entry) => entry.cmd === cmd && entry.method === 'session/new') ? true : undefined,
        );
        const start = w.readLog().find((entry) => entry.event === 'start' && entry.cmd === cmd);
        assert.deepEqual(start?.args, [...args], agent);
        launched.child.stdin.end();
        assert.equal((await launched.done).code, 0, agent);
      } finally {
        if (launched.child.exitCode === null) launched.child.kill('SIGKILL');
      }
    }
  } finally {
    w.restore();
  }
});

test('a missing ACP adapter says how to install it and that --tui is the vendor CLI', () => {
  const w = world();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-noadapter-'));
  fs.symlinkSync(path.join(BIN_DIR, 'codex'), path.join(dir, 'codex'));
  const env = { ...w.env, PATH: `${dir}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}/usr/bin:/bin` };
  try {
    const result = run(['run', 'codex'], env);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /`codex-acp` is not on PATH/);
    assert.match(result.stderr, /npm install -g @agentclientprotocol\/codex-acp/);
    assert.match(result.stderr, /`telepathy run --tui codex` starts the Codex CLI instead/);
    assert.equal(w.readLog().length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    w.restore();
  }
});

test('agents without a headless plane are refused', () => {
  const w = world();
  try {
    const result = run(['run', '--headless', 'hermes'], w.env);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /no headless control plane/);
    const acp = run(['run', '--acp', 'pi'], w.env);
    assert.equal(acp.status, 1);
    assert.match(acp.stderr, /no ACP launcher/);
    const both = run(['run', '--tui', '--headless', 'claude'], w.env);
    assert.equal(both.status, 1);
    assert.match(both.stderr, /cannot be combined with --headless/);
  } finally {
    w.restore();
  }
});

test('a sandbox does not inherit a live host delivery channel', () => {
  const previous = {
    CLAUDE_CODE_MESSAGING_SOCKET: process.env.CLAUDE_CODE_MESSAGING_SOCKET,
    CLAUDE_CODE_MESSAGING_TOKEN: process.env.CLAUDE_CODE_MESSAGING_TOKEN,
    ANTIGRAVITY_AGENTAPI_EXE: process.env.ANTIGRAVITY_AGENTAPI_EXE,
  };
  process.env.CLAUDE_CODE_MESSAGING_SOCKET = '/tmp/real-claude.sock';
  process.env.CLAUDE_CODE_MESSAGING_TOKEN = 'real-token';
  process.env.ANTIGRAVITY_AGENTAPI_EXE = '/Applications/Antigravity.app/language_server';
  const sb = makeSandbox();
  try {
    assert.equal(sb.env.CLAUDE_CODE_MESSAGING_SOCKET, undefined);
    assert.equal(sb.env.CLAUDE_CODE_MESSAGING_TOKEN, undefined);
    assert.equal(sb.env.ANTIGRAVITY_AGENTAPI_EXE, undefined);
  } finally {
    sb.cleanup();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('the bundled CLI starts with a shebang when the bundle has been built', () => {
  const file = path.join(ROOT, 'cli', 'dist', 'telepathy.mjs');
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.startsWith('#!/usr/bin/env node\n'));
  assert.ok(fs.statSync(file).mode & 0o111);
  const reported = spawnSync(process.execPath, [file, '--version'], { encoding: 'utf8' });
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { version: string };
  assert.equal(reported.stdout.trim(), pkg.version);
});

test('an ACP update that echoes the prompt confirms before the turn finishes', async () => {
  const w = world({ FAKE_ACP_TOOL_ECHO: '1', FAKE_ACP_HOLD_MS: '4000' });
  confirmEnv();
  const launched = spawnCli(['run', '--headless', '--name', 'tool', 'copilot'], w.env);
  try {
    await waitFor(() => (launched.err().includes('is up') ? true : undefined));
    const self = sender();
    const started = Date.now();
    const sent = await sendMessage(self, 'copilot:tool', 'run a tool');
    assert.equal(sent.ok, true, sent.ok ? '' : sent.error);
    assert.ok(Date.now() - started < 3000);
  } finally {
    await stop(w.env, 'tool', launched.done, launched.child).catch(() => launched.child.kill('SIGKILL'));
    w.restore();
  }
});

test('a Copilot sessionStart initialPrompt does not confirm before user.message', async () => {
  const w = world({
    FAKE_ACP_TOOL_FIRST: '1',
    FAKE_ACP_HOLD_MS: '4000',
    FAKE_ACP_EVENTS_AFTER_MS: '400',
    FAKE_ACP_INITIAL_PROMPT: '1',
  });
  confirmEnv();
  const launched = spawnCli(['run', '--headless', '--name', 'tool', 'copilot'], w.env);
  try {
    await waitFor(() => (launched.err().includes('is up') ? true : undefined));
    const self = sender();
    const started = Date.now();
    const sent = await sendMessage(self, 'copilot:tool', 'run a tool');
    const elapsed = Date.now() - started;
    assert.equal(sent.ok, true, sent.ok ? '' : sent.error);
    assert.ok(elapsed >= 300, `confirmed on sessionStart initialPrompt (${elapsed}ms)`);
    assert.ok(elapsed < 3000, `confirmed too late (${elapsed}ms)`);
  } finally {
    await stop(w.env, 'tool', launched.done, launched.child).catch(() => launched.child.kill('SIGKILL'));
    w.restore();
  }
});

test('a Copilot update that does not echo the prompt waits for events.jsonl', async () => {
  const w = world({ FAKE_ACP_TOOL_FIRST: '1', FAKE_ACP_HOLD_MS: '4000', FAKE_ACP_EVENTS_AFTER_MS: '350' });
  confirmEnv();
  const launched = spawnCli(['run', '--headless', '--name', 'tool', 'copilot'], w.env);
  try {
    await waitFor(() => (launched.err().includes('is up') ? true : undefined));
    const self = sender();
    const started = Date.now();
    const sent = await sendMessage(self, 'copilot:tool', 'run a tool');
    const elapsed = Date.now() - started;
    assert.equal(sent.ok, true, sent.ok ? '' : sent.error);
    assert.ok(elapsed >= 300, `confirmed too early (${elapsed}ms)`);
    assert.ok(elapsed < 3000, `confirmed too late (${elapsed}ms)`);
  } finally {
    await stop(w.env, 'tool', launched.done, launched.child).catch(() => launched.child.kill('SIGKILL'));
    w.restore();
  }
});

test('ACP messages are separated by a newline', async () => {
  const w = world({ FAKE_ACP_TWO: '1' });
  confirmEnv();
  const launched = spawnCli(['run', '--headless', '--name', 'lines', 'copilot'], w.env);
  try {
    await waitFor(() => (launched.err().includes('is up') ? true : undefined));
    const self = sender();
    const sent = await sendMessage(self, 'copilot:lines', 'hi');
    assert.equal(sent.ok, true, sent.ok ? '' : sent.error);
    await waitFor(() => (launched.out().includes('one\ntwo') ? true : undefined));
  } finally {
    await stop(w.env, 'lines', launched.done, launched.child).catch(() => launched.child.kill('SIGKILL'));
    w.restore();
  }
});

test('an ACP auth failure after the prompt exits', async () => {
  const w = world({ FAKE_ACP_AUTH_LATE: '1' });
  confirmEnv();
  const launched = spawnCli(['run', '--headless', '--name', 'late', 'copilot'], w.env);
  try {
    await waitFor(() => (launched.err().includes('is up') ? true : undefined));
    const self = sender();
    const pending = sendMessage(self, 'copilot:late', 'hi');
    const result = await Promise.race([
      launched.done,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`auth hang: ${launched.err()}\n${launched.out()}`)), 8000)),
    ]);
    assert.notEqual(result.code, 0);
    assert.match(`${launched.out()}\n${launched.err()}`, /authenticat/i);
    await pending.catch(() => undefined);
  } finally {
    if (launched.child.exitCode === null) launched.child.kill('SIGKILL');
    w.restore();
  }
});

test('ACP text chunks are one stream, not one line each', async () => {
  const w = world({ FAKE_ACP_SPLIT: '1' });
  confirmEnv();
  const launched = spawnCli(['run', '--headless', '--name', 'chunks', 'copilot'], w.env);
  try {
    await waitFor(() => (launched.err().includes('is up') ? true : undefined));
    const self = sender();
    const sent = await sendMessage(self, 'copilot:chunks', 'hi');
    assert.equal(sent.ok, true, sent.ok ? '' : sent.error);
    await waitFor(() => (launched.out().includes('Hello there') ? true : undefined));
    assert.doesNotMatch(launched.out(), /Hello\n/);
  } finally {
    await stop(w.env, 'chunks', launched.done, launched.child).catch(() => launched.child.kill('SIGKILL'));
    w.restore();
  }
});

test('/exit and /quit stop the ACP host instead of prompting the agent', async () => {
  for (const command of ['/exit', '/quit', '/EXIT']) {
    const w = world();
    const launched = spawnCli(['run', 'copilot'], w.env);
    try {
      await waitFor(() => (launched.out().includes('session ') ? true : undefined));
      launched.child.stdin.write('hello there\n');
      await waitFor(() =>
        w.readLog().some((entry) => entry.method === 'session/prompt' && JSON.stringify(entry.params).includes('hello there')) ? true : undefined,
      );
      launched.child.stdin.write(`${command}\n`);
      const result = await Promise.race([
        launched.done,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${command} hung`)), 4000)),
      ]);
      assert.equal(result.code, 0);
      assert.equal(
        w.readLog().some((entry) => entry.method === 'session/prompt' && JSON.stringify(entry.params).toLowerCase().includes(command.toLowerCase())),
        false,
      );
    } finally {
      if (launched.child.exitCode === null) launched.child.kill('SIGKILL');
      w.restore();
    }
  }
});

test('/exit during a permission prompt or a running turn stops the host', async () => {
  const permission = world({ FAKE_ACP_PERMISSION: '1' });
  const asking = spawnCli(['run', 'copilot'], permission.env);
  try {
    await waitFor(() => (asking.out().includes('session ') ? true : undefined));
    asking.child.stdin.write('needs permission\n');
    await waitFor(() => (asking.out().includes('permission requested') ? true : undefined));
    asking.child.stdin.write('/quit\n');
    const result = await Promise.race([
      asking.done,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('/quit during permission hung')), 4000)),
    ]);
    assert.equal(result.code, 0);
    assert.equal(
      permission.readLog().some((entry) => entry.method === 'session/prompt' && JSON.stringify(entry.params).includes('/quit')),
      false,
    );
  } finally {
    if (asking.child.exitCode === null) asking.child.kill('SIGKILL');
    permission.restore();
  }

  const held = world({ FAKE_ACP_HOLD_MS: '8000' });
  const running = spawnCli(['run', 'copilot'], held.env);
  try {
    await waitFor(() => (running.out().includes('session ') ? true : undefined));
    running.child.stdin.write('hold this turn\n');
    await waitFor(() =>
      held.readLog().some((entry) => entry.method === 'session/prompt' && JSON.stringify(entry.params).includes('hold this turn')) ? true : undefined,
    );
    running.child.stdin.write('  /exit  \n');
    const result = await Promise.race([
      running.done,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('/exit during turn hung')), 4000)),
    ]);
    assert.equal(result.code, 0);
    assert.equal(held.readLog().some((entry) => entry.method === 'session/cancel'), false);
    assert.equal(
      held.readLog().some((entry) => entry.method === 'session/prompt' && JSON.stringify(entry.params).toLowerCase().includes('/exit')),
      false,
    );
  } finally {
    if (running.child.exitCode === null) running.child.kill('SIGKILL');
    held.restore();
  }
});

test('Ctrl-C cancels the ACP turn, and a second Ctrl-C exits', async () => {
  const w = world({ FAKE_ACP_HOLD_MS: '8000' });
  const launched = spawnCli(['run', 'copilot'], w.env);
  try {
    await waitFor(() => (launched.out().includes('session ') ? true : undefined));
    launched.child.stdin.write('hold this turn\n');
    await waitFor(() =>
      w.readLog().some((entry) => entry.method === 'session/prompt' && JSON.stringify(entry.params).includes('hold this turn')) ? true : undefined,
    );
    process.kill(launched.child.pid as number, 'SIGINT');
    await waitFor(() => (w.readLog().some((entry) => entry.method === 'session/cancel') ? true : undefined));
    assert.equal(launched.child.exitCode, null);
    process.kill(launched.child.pid as number, 'SIGINT');
    const result = await Promise.race([
      launched.done,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('second Ctrl-C hung')), 4000)),
    ]);
    assert.equal(result.code, 0);
  } finally {
    if (launched.child.exitCode === null) launched.child.kill('SIGKILL');
    w.restore();
  }
});

test('a cancelled permission does not consume the next line', async () => {
  const w = world({ FAKE_ACP_PERMISSION: '1' });
  const launched = spawnCli(['run', 'copilot'], w.env);
  try {
    await waitFor(() => (launched.out().includes('session ') ? true : undefined));
    launched.child.stdin.write('first prompt\n');
    await waitFor(() => (launched.out().includes('permission requested') ? true : undefined));
    process.kill(launched.child.pid as number, 'SIGINT');
    await waitFor(() => (w.readLog().some((entry) => entry.method === 'session/cancel') ? true : undefined));
    launched.child.stdin.write('second prompt\n');
    await waitFor(() =>
      w.readLog().some((entry) => entry.method === 'session/prompt' && JSON.stringify(entry.params).includes('second prompt')) ? true : undefined,
    );
    launched.child.stdin.end();
    const result = await launched.done;
    assert.equal(result.code, 0);
  } finally {
    if (launched.child.exitCode === null) launched.child.kill('SIGKILL');
    w.restore();
  }
});

test('an ACP agent that fails to authenticate exits instead of waiting', async () => {
  const w = world({ FAKE_ACP_AUTH_HANG: '1' });
  const launched = spawnCli(['run', 'copilot'], w.env);
  try {
    const result = await Promise.race([
      launched.done,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`auth hang: ${launched.err()}`)), 4000)),
    ]);
    assert.notEqual(result.code, 0);
    assert.match(result.err, /authenticat/i);
  } finally {
    if (launched.child.exitCode === null) launched.child.kill('SIGKILL');
    w.restore();
  }
});

test('isolation does not assign CLAUDE_CONFIG_DIR', async () => {
  const w = world();
  const dir = path.join(w.sb.env.HOME, '.claude', 'plugins');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'installed_plugins.json'),
    JSON.stringify({ plugins: { 'telepathy@telepathy': [{ version: '0.9.0', installPath: dir }] } }),
  );
  const env = { ...w.env };
  delete env.CLAUDE_CONFIG_DIR;
  const launched = spawnCli(['run', '--headless', '--name', 'plain', 'claude'], env);
  try {
    const started = await waitFor(() => w.readLog().find((entry) => entry.cmd === 'claude' && entry.args?.includes('stream-json') && entry.name === 'plain'));
    assert.equal(started.claudeConfig, undefined);
    assert.ok(started.pluginDirs?.includes(dir));
  } finally {
    await stop(env, 'plain', launched.done, launched.child).catch(() => launched.child.kill('SIGKILL'));
    w.restore();
  }
});

test('an installed plugin keeps the --name and is not a second host peer', async () => {
  const w = world();
  plantClaude(w.sb);
  const launched = spawnCli(['run', '--headless', '--name', 'box', 'claude'], w.env);
  try {
    await waitFor(() => {
      const started = w.readLog().find((entry) => entry.cmd === 'claude' && entry.args?.includes('stream-json'));
      return started?.name === 'box' ? started : undefined;
    });
    const started = w.readLog().find((entry) => entry.cmd === 'claude' && entry.args?.includes('stream-json'));
    assert.equal(started?.name, 'box');
    assert.equal(started?.home, w.sb.home);
    assert.ok(started?.pluginDirs?.includes(path.join(w.sb.env.CLAUDE_CONFIG_DIR, 'plugins')));
    assert.equal(fs.existsSync(path.join(w.sb.home, 'peers', 'claude-h-box', 'hosted.json')), false);
    assert.equal(w.readLog().some((entry) => entry.event === 'stdin'), false);
    assert.equal(started?.claudeConfig, w.sb.env.CLAUDE_CONFIG_DIR);
  } finally {
    await stop(w.env, 'box', launched.done, launched.child).catch(() => launched.child.kill('SIGKILL'));
    w.restore();
  }
});

test('claude ACP uses claude-agent-acp and falls back to claude-code-acp', async () => {
  const w = world();
  const launched = spawnCli(['run', '--headless', '--acp', '--name', 'ada', 'claude'], w.env);
  try {
    await waitFor(() => (w.readLog().some((entry) => entry.cmd === 'claude-agent-acp') ? true : undefined));
  } finally {
    await stop(w.env, 'ada', launched.done, launched.child).catch(() => launched.child.kill('SIGKILL'));
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-acp-'));
  fs.symlinkSync(path.join(BIN_DIR, 'claude'), path.join(dir, 'claude'));
  fs.symlinkSync(path.join(BIN_DIR, 'claude-code-acp'), path.join(dir, 'claude-code-acp'));
  const env = { ...w.env, PATH: `${dir}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}/usr/bin:/bin` };
  const fallback = spawnCli(['run', '--headless', '--acp', '--name', 'old', 'claude'], env);
  try {
    await waitFor(() => (w.readLog().some((entry) => entry.cmd === 'claude-code-acp') ? true : undefined));
  } finally {
    await stop(env, 'old', fallback.done, fallback.child).catch(() => fallback.child.kill('SIGKILL'));
    fs.rmSync(dir, { recursive: true, force: true });
    w.restore();
  }
});

test('a bin symlink named telepathy runs the CLI', () => {
  const w = world();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-bin-'));
  try {
    const link = path.join(dir, 'telepathy');
    fs.symlinkSync(CLI, link);
    const result = spawnSync(process.execPath, [link, '--version'], { env: w.env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /0\.0\.0-dev/);
    assert.equal(result.stdout.trim().length > 0, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    w.restore();
  }
});

test('--telepathy-auto-update is handled by the CLI and by the real spawned entry', async () => {
  const w = world();
  try {
    const direct = run(['--telepathy-auto-update'], { ...w.env, TELEPATHY_AUTO_UPDATE: '0' });
    assert.equal(direct.status, 0, direct.stderr);
    assert.doesNotMatch(`${direct.stdout}${direct.stderr}`, /Unknown command/);
    assert.match(fs.readFileSync(path.join(w.sb.home, 'auto-update.log'), 'utf8'), /skipped: auto-update disabled/);
    fs.rmSync(path.join(w.sb.home, 'auto-update.log'), { force: true });
    fs.rmSync(path.join(w.sb.home, 'auto-update.json'), { force: true });
    process.env.TELEPATHY_AUTO_UPDATE = '1';
    process.env.TELEPATHY_LATEST_VERSION = '0.9.0';
    delete process.env.TELEPATHY_AUTO_UPDATE_ENTRY;
    scheduleAutoUpdate('test');
    const log = path.join(w.sb.home, 'auto-update.log');
    await waitFor(() => {
      if (!fs.existsSync(log)) return undefined;
      const text = fs.readFileSync(log, 'utf8');
      if (text.includes('Unknown command')) throw new Error(text);
      return /current 0\.9\.0/.test(text) ? true : undefined;
    });
    assert.equal(fs.existsSync(path.join(w.sb.home, 'github-version.json')), false);
  } finally {
    delete process.env.TELEPATHY_AUTO_UPDATE_ENTRY;
    w.restore();
  }
});

test('the bundled CLI handles --telepathy-auto-update', () => {
  const file = path.join(ROOT, 'cli', 'dist', 'telepathy.mjs');
  if (!fs.existsSync(file)) return;
  const w = world();
  try {
    const result = spawnSync(process.execPath, [file, '--telepathy-auto-update'], {
      env: { ...w.env, TELEPATHY_AUTO_UPDATE: '0' },
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(`${result.stdout}${result.stderr}`, /Unknown command/);
    assert.match(fs.readFileSync(path.join(w.sb.home, 'auto-update.log'), 'utf8'), /skipped: auto-update disabled/);
  } finally {
    w.restore();
  }
});

test('update skips a current install and the Codex restart note', () => {
  const w = world();
  plantClaude(w.sb);
  try {
    const result = run(['update'], w.env);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /already current/);
    assert.doesNotMatch(result.stdout, /Hook failed/);
    assert.equal(
      w.readLog().some((entry) => entry.args?.includes('plugin')),
      false,
    );
  } finally {
    w.restore();
  }
});

test('an isolated TELEPATHY_HOME does not see installs outside it', async () => {
  const w = world();
  plantClaude(w.sb);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-outside-'));
  const versionDir = path.join(outside, 'plugins', 'cache', 'telepathy', 'telepathy', '0.0.1');
  fs.mkdirSync(versionDir, { recursive: true });
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = outside;
  process.env.TELEPATHY_AUTO_UPDATE = '1';
  process.env.TELEPATHY_LATEST_VERSION = '9.9.9';
  try {
    const installs = installsInScope();
    assert.ok(installs.some((install) => install.agent === 'claude'));
    assert.equal(installs.some((install) => install.dir.startsWith(outside)), false);
    const status = run(['status'], { ...w.env, CODEX_HOME: outside });
    assert.match(status.stdout, /Codex 0\.0\.1/);
    await runAutoUpdate();
    assert.equal(fs.existsSync(versionDir), true);
    assert.equal(fs.existsSync(path.join(w.sb.home, 'github-version.json')), false);
  } finally {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
    fs.rmSync(outside, { recursive: true, force: true });
    w.restore();
  }
});

test('MCP configs use only the placeholder syntax that harness expands', () => {
  const claude = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin/claude.mcp.json'), 'utf8')) as {
    mcpServers: { bridge: { env: Record<string, string> } };
  };
  for (const name of FORWARDED_ENV) assert.equal(claude.mcpServers.bridge.env[name], `\${${name}:-}`);
  const cursor = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin/cursor.mcp.json'), 'utf8')) as {
    mcpServers: { telepathy: { env: Record<string, string> } };
  };
  for (const name of FORWARDED_ENV) assert.equal(cursor.mcpServers.telepathy.env[name], `\${env:${name}}`);
  const codex = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin/codex.mcp.json'), 'utf8')) as {
    mcpServers: { bridge: { env_vars: string[] } };
  };
  for (const name of FORWARDED_ENV) assert.ok(codex.mcpServers.bridge.env_vars.includes(name));
  for (const file of ['plugin/copilot.mcp.json', 'plugin/devin.mcp.json', 'plugin/grok.mcp.json', 'qwen-extension.json', '.kimi-plugin/plugin.json', 'antigravity/mcp_config.json']) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.doesNotMatch(text, /\$\{TELEPATHY_/, `${file} still assigns a \${TELEPATHY_} placeholder`);
    assert.doesNotMatch(text, /"CODEX_HOME"/, `${file} still assigns CODEX_HOME`);
  }
});

test('agy is the antigravity alias, and headless refuses a consumer login', () => {
  const w = world();
  try {
    const listed = parseRunArgs(['agy', '--conversation', 'abc']);
    assert.equal(listed.agent, 'agy');
    const refused = run(['run', '--headless', '--name', 'box', 'agy'], w.env);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /consumer login/);
    assert.match(refused.stderr, /GEMINI_API_KEY/);
    assert.equal(w.readLog().some((entry) => entry.event === 'start'), false);
  } finally {
    w.restore();
  }
});

test('headless agy uses stream-json and an API key, not agy -p', async () => {
  const w = world({ GEMINI_API_KEY: 'test-key' });
  const settings = path.join(w.env.HOME as string, '.gemini', 'antigravity-cli', 'settings.json');
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  fs.writeFileSync(settings, JSON.stringify({ modelProvider: 'gemini' }));
  const launched = spawnCli(['run', '--headless', '--name', 'box', 'antigravity', '--conversation', 'conv-kept'], w.env);
  try {
    await waitFor(() => (launched.err().includes('is up') ? true : undefined));
    const started = await waitFor(() => w.readLog().find((entry) => entry.event === 'start' && entry.args?.includes('stream-json')));
    assert.ok(started?.args?.includes('--input-format'));
    assert.ok(started?.args?.includes('stream-json'));
    assert.equal(started?.args?.includes('-p'), false);
    assert.ok(started?.args?.includes('--conversation'));
    assert.ok(started?.args?.includes('conv-kept'));
    assert.equal(JSON.parse(fs.readFileSync(settings, 'utf8')).modelProvider, 'gemini');
    const self = sender();
    const sent = await sendMessage(self, 'antigravity:box', 'hello agy');
    assert.equal(sent.ok, true, sent.ok ? '' : sent.error);
    await waitFor(() => (w.readLog().some((entry) => entry.event === 'stdin' && entry.line?.includes('telepathy-id:')) ? true : undefined));
  } finally {
    await stop(w.env, 'box', launched.done, launched.child).catch(() => launched.child.kill('SIGKILL'));
    w.restore();
  }
});

test('an unexpanded placeholder is not a home, a name, or a transcript dir', () => {
  const saved = {
    TELEPATHY_HOME: process.env.TELEPATHY_HOME,
    TELEPATHY_NAME: process.env.TELEPATHY_NAME,
  };
  process.env.TELEPATHY_HOME = '${TELEPATHY_HOME}';
  process.env.TELEPATHY_NAME = '${TELEPATHY_NAME}';
  try {
    assert.equal(configuredEnv('TELEPATHY_HOME'), undefined);
    assert.equal(stateDir().includes('${'), false);
    assert.equal(configuredStableName(), undefined);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('run does not install or edit the Gemini config', async () => {
  const w = world();
  const launched = spawnCli(['run', '--tui', 'agy'], w.env);
  try {
    await waitFor(() => (w.readLog().some((entry) => entry.event === 'start' && entry.cmd === 'agy') ? true : undefined));
    assert.equal(
      w.readLog().some((entry) => entry.args?.includes('plugin')),
      false,
    );
    assert.equal(fs.existsSync(path.join(w.env.HOME as string, '.gemini', 'config', 'config.json')), false);
  } finally {
    if (launched.child.exitCode === null) launched.child.kill('SIGKILL');
    w.restore();
  }
});

test('the real home state directory is untouched', () => {
  assert.equal(fs.existsSync(REAL_STATE), realStateBefore);
});

const inboxFiles = (peerId: string) => {
  try {
    return fs.readdirSync(inboxDir(peerId)).filter((name) => /^m-.*\.json$/.test(name));
  } catch {
    return [];
  }
};

/** The id of the message whose body has `text`, wherever it is now. */
function messageIdWith(peerId: string, text: string): string {
  for (const dir of [inboxDir(peerId), path.join(path.dirname(inboxDir(peerId)), 'archive')]) {
    for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      if (fs.readFileSync(path.join(dir, name), 'utf8').includes(text)) return name.replace(/\.json$/, '');
    }
  }
  throw new Error(`no message with ${text}`);
}

function statusOf(home: string, peerId: string): { status?: string; at?: string } {
  try {
    return JSON.parse(fs.readFileSync(path.join(home, 'peers', peerId, 'status.json'), 'utf8')) as { status?: string; at?: string };
  } catch {
    return {};
  }
}

test('the ACP host takes the message as its prompt goes, so no hook can claim it too, and a real withdraw still cancels it', async () => {
  const w = world({ FAKE_ACP_DELAY_MS: '800' });
  confirmEnv();
  process.env.TELEPATHY_CONFIRM_ABORT_MS = '4000';
  const peerId = 'copilot-h-gem';
  const launched = spawnCli(['run', '--headless', '--name', 'gem', 'copilot'], w.env);
  try {
    await waitFor(() => (launched.err().includes('is up') ? true : undefined));
    const self = sender();
    const claimed = sendMessage(self, 'copilot:gem', 'claim-not-cancel');
    await waitFor(() =>
      w.readLog().some((entry) => entry.method === 'session/prompt' && JSON.stringify(entry.params).includes('claim-not-cancel')) ? true : undefined,
    );
    // Out of the inbox before session/prompt went: a hook or in-process plugin finds nothing to deliver again.
    assert.deepEqual(inboxFiles(peerId), []);
    const sent = await claimed;
    assert.equal(sent.ok, true, sent.ok ? '' : sent.error);
    assert.equal(w.readLog().some((entry) => entry.method === 'session/cancel'), false);
    await waitFor(() => (statusOf(w.sb.home, peerId).status === 'idle' ? true : undefined));

    const recalled = sendMessage(self, 'copilot:gem', 'withdraw-cancels');
    await waitFor(() =>
      w.readLog().some((entry) => entry.method === 'session/prompt' && JSON.stringify(entry.params).includes('withdraw-cancels')) ? true : undefined,
    );
    // The sender's withdraw takes it back from the archive, and the host cancels the turn.
    assert.equal(withdrawEverywhere(peerId, messageIdWith(peerId, 'withdraw-cancels')), 'withdrawn');
    await waitFor(() => (w.readLog().some((entry) => entry.method === 'session/cancel') ? true : undefined));
    const failed = await recalled;
    assert.equal(failed.ok, false);
    await waitFor(() => (statusOf(w.sb.home, peerId).status === 'idle' ? true : undefined));
    const prompts = w.readLog().filter((entry) => entry.method === 'session/prompt');
    assert.equal(prompts.length, 2);
  } finally {
    await stop(w.env, 'gem', launched.done, launched.child).catch(() => launched.child.kill('SIGKILL'));
    w.restore();
  }
});

test('an installed Copilot plugin still resumes the same harness session', async () => {
  const w = world({ FAKE_ACP_SESSION_ID: 'sess-keep' });
  plantCopilot(w.env.HOME as string);
  const first = spawnCli(['run', '--name', 'gem', 'copilot'], w.env);
  try {
    await waitFor(() => (first.out().includes('session sess-keep') ? true : undefined));
    const started = w.readLog().find((entry) => entry.event === 'start' && entry.cmd === 'copilot');
    assert.equal(started?.name, 'gem');
    assert.equal(fs.existsSync(path.join(w.sb.home, 'peers', 'copilot-h-gem', 'hosted.json')), false);
    await waitFor(() => (fs.existsSync(path.join(w.sb.home, 'peers', 'copilot-h-gem', 'harness-session.json')) ? true : undefined));
    first.child.stdin.end();
    await first.done;
  } finally {
    if (first.child.exitCode === null) first.child.kill('SIGKILL');
  }
  const second = spawnCli(['run', '--name', 'gem', 'copilot'], w.env);
  try {
    await waitFor(() => (w.readLog().some((entry) => entry.method === 'session/load') ? true : undefined));
    const loaded = w.readLog().find((entry) => entry.method === 'session/load');
    assert.equal((loaded?.params as { sessionId?: string } | undefined)?.sessionId, 'sess-keep');
    assert.equal(w.readLog().filter((entry) => entry.method === 'session/new').length, 1);
    const starts = w.readLog().filter((entry) => entry.event === 'start' && entry.cmd === 'copilot');
    assert.equal(starts.length, 2);
    assert.ok(starts.every((entry) => entry.name === 'gem'));
    assert.equal(fs.existsSync(path.join(w.sb.home, 'peers', 'copilot-h-gem', 'hosted.json')), false);
    second.child.stdin.end();
    await second.done;
  } finally {
    if (second.child.exitCode === null) second.child.kill('SIGKILL');
    w.restore();
  }
});

test('telepathy run copilot --resume loads that session when the plugin is installed', async () => {
  const w = world();
  plantCopilot(w.env.HOME as string);
  const launched = spawnCli(['run', 'copilot', '--resume', 'sess-explicit'], w.env);
  try {
    await waitFor(() => (w.readLog().some((entry) => entry.method === 'session/load') ? true : undefined));
    const loaded = w.readLog().find((entry) => entry.method === 'session/load');
    assert.equal((loaded?.params as { sessionId?: string } | undefined)?.sessionId, 'sess-explicit');
    assert.equal(w.readLog().some((entry) => entry.method === 'session/new'), false);
    const started = w.readLog().find((entry) => entry.event === 'start' && entry.cmd === 'copilot');
    assert.ok(started?.args?.includes('--resume'));
    assert.ok(started?.args?.includes('sess-explicit'));
    launched.child.stdin.end();
    await launched.done;
  } finally {
    if (launched.child.exitCode === null) launched.child.kill('SIGKILL');
    w.restore();
  }
});

test('a named ACP session without the plugin still resumes and keeps its host peer', async () => {
  const w = world({ FAKE_ACP_SESSION_ID: 'sess-keep' });
  const first = spawnCli(['run', '--name', 'gem', 'copilot'], w.env);
  try {
    await waitFor(() => (first.out().includes('session sess-keep') ? true : undefined));
    await waitFor(() => (fs.existsSync(path.join(w.sb.home, 'peers', 'copilot-h-gem', 'hosted.json')) ? true : undefined));
    first.child.stdin.end();
    await first.done;
  } finally {
    if (first.child.exitCode === null) first.child.kill('SIGKILL');
  }
  const second = spawnCli(['run', '--name', 'gem', 'copilot'], w.env);
  try {
    await waitFor(() => (second.out().includes('session sess-keep') ? true : undefined));
    const loaded = w.readLog().find((entry) => entry.method === 'session/load');
    assert.equal((loaded?.params as { sessionId?: string } | undefined)?.sessionId, 'sess-keep');
    assert.equal(w.readLog().filter((entry) => entry.method === 'session/new').length, 1);
    await waitFor(() => (fs.existsSync(path.join(w.sb.home, 'peers', 'copilot-h-gem', 'hosted.json')) ? true : undefined));
    second.child.stdin.end();
    await second.done;
  } finally {
    if (second.child.exitCode === null) second.child.kill('SIGKILL');
    w.restore();
  }
});

test('copilot userPromptSubmitted skips a prompt the ACP host already injected', () => {
  const w = world();
  const agent = fakeAgent();
  const hook = path.join(ROOT, 'src', 'hook.ts');
  const env = { ...w.env, TELEPATHY_NAME: 'gem', TELEPATHY_AGENT_PID: String(agent.pid) };
  const runHookSrc = (action: string, event: string, input: object) =>
    spawnSync(process.execPath, [hook, '--agent', 'copilot', action, event], {
      input: JSON.stringify(input),
      env,
      encoding: 'utf8',
    });
  const peerId = 'copilot-sess-keep';
  try {
    const started = runHookSrc('session-start', 'sessionStart', { sessionId: 'sess-keep', cwd: '/work' });
    assert.equal(started.status, 0, started.stderr);
    assert.equal(readPeer(peerId)?.name, 'gem');
    const from = { id: 'claude-sender', agent: 'claude' as const, name: 'sender', address: 'claude:sender' };
    const to = { id: peerId, agent: 'copilot' as const, name: 'gem', address: 'copilot:gem' };
    const injected: Message = {
      id: 'm-000000001-aaaaaa',
      from,
      to,
      body: 'INJECTED-BODY',
      sentAt: new Date().toISOString(),
    };
    const other: Message = {
      id: 'm-000000002-bbbbbb',
      from,
      to,
      body: 'OTHER-BODY',
      sentAt: new Date().toISOString(),
    };
    writeToInbox(injected);
    writeToInbox(other);
    const submitted = runHookSrc('inbox', 'userPromptSubmitted', {
      sessionId: 'sess-keep',
      cwd: '/work',
      prompt: formatAsUserTurn(injected),
    });
    assert.equal(submitted.status, 0, submitted.stderr);
    assert.match(submitted.stdout, /OTHER-BODY/);
    assert.doesNotMatch(submitted.stdout, /INJECTED-BODY/);
    assert.equal(fs.existsSync(path.join(inboxDir(peerId), `${injected.id}.json`)), true);
    assert.equal(fs.existsSync(path.join(inboxDir(peerId), `${other.id}.json`)), false);
    assert.equal(statusOf(w.sb.home, peerId).status, 'busy');
    const ended = runHookSrc('turn-end', 'agentStop', { sessionId: 'sess-keep', cwd: '/work' });
    assert.equal(ended.status, 0, ended.stderr);
    assert.equal(ended.stdout.trim(), '');
    assert.equal(fs.existsSync(path.join(inboxDir(peerId), `${injected.id}.json`)), true);
    assert.equal(statusOf(w.sb.home, peerId).status, 'idle');
    const later = runHookSrc('inbox', 'userPromptSubmitted', { sessionId: 'sess-keep', cwd: '/work', prompt: 'just typing' });
    assert.equal(later.status, 0, later.stderr);
    assert.match(later.stdout, /INJECTED-BODY/);
    assert.equal(fs.existsSync(path.join(inboxDir(peerId), `${injected.id}.json`)), false);
  } finally {
    agent.kill('SIGKILL');
    w.restore();
  }
});

test('copilot session-start records events.jsonl under COPILOT_HOME, not --plugin-dir', () => {
  const w = world();
  const agent = fakeAgent();
  const copilotHome = path.join(path.dirname(w.sb.home), 'copilot-home');
  const pluginDir = path.join(path.dirname(w.sb.home), 'plugin-dir');
  const env = { ...w.env, COPILOT_HOME: copilotHome, TELEPATHY_AGENT_PID: String(agent.pid) };
  try {
    const result = spawnSync(process.execPath, [path.join(ROOT, 'src', 'hook.ts'), '--agent', 'copilot', 'session-start', 'sessionStart', '--plugin-dir', pluginDir], {
      input: JSON.stringify({ sessionId: 'sess-keep', cwd: '/work' }),
      env,
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    const session = JSON.parse(fs.readFileSync(path.join(w.sb.home, 'peers', 'copilot-sess-keep', 'session.json'), 'utf8')) as { transcriptPath?: string };
    const expected = path.join(copilotHome, 'session-state', 'sess-keep', 'events.jsonl');
    assert.equal(session.transcriptPath, expected);
    assert.equal(session.transcriptPath?.includes(pluginDir), false);
  } finally {
    agent.kill('SIGKILL');
    w.restore();
  }
});

test('a Copilot session is reachable before the first prompt, including after resume', async () => {
  const w = world({ FAKE_ACP_SESSION_ID: 'sess-keep' });
  plantCopilot(w.env.HOME as string);
  confirmEnv();
  const previousAbort = process.env.TELEPATHY_CONFIRM_ABORT_MS;
  const previousGrace = process.env.TELEPATHY_CONFIRM_GRACE_MS;
  // The marker is usually visible at once. A loaded machine can spend this window inside `ps`
  // before the host's echo is on disk. Success still returns as soon as the marker appears.
  process.env.TELEPATHY_CONFIRM_ABORT_MS = '30000';
  process.env.TELEPATHY_CONFIRM_GRACE_MS = '2000';
  const peerId = 'copilot-sess-keep';
  const self = sender();
  let logFrom = 0;

  const waitReady = async () => {
    const from = logFrom;
    const pid = await waitFor(() => {
      const started = w
        .readLog()
        .slice(from)
        .find((entry) => entry.event === 'start' && entry.cmd === 'copilot' && typeof entry.pid === 'number');
      if (!started?.pid) return undefined;
      clearProcessListCache();
      const peer = readPeer(peerId);
      if (!peer || !isPeerAlive(peer) || peer.stableName !== 'gem') return undefined;
      return started.pid;
    }, 60_000);
    logFrom = w.readLog().length;
    return pid;
  };
  const hidePidPlaceholder = async (pid: number) => {
    const listed = await waitFor(() => {
      clearProcessListCache();
      registerPresence('copilot', pid, { cwd: '/work' });
      registerStableName('copilot', `copilot-${pid}`, 'gem');
      const rows = listPeers().filter((peer) => peer.agent === 'copilot');
      if (rows.length !== 1 || rows[0]?.id !== peerId) return undefined;
      const resolved = resolvePeer('copilot:gem', rows);
      if (!('peer' in resolved) || resolved.peer.id !== peerId || !isPeerAlive(resolved.peer)) return undefined;
      return rows;
    }, 60_000);
    const described = describePeer(listed[0] as NonNullable<(typeof listed)[number]>);
    assert.match(described, /the host delivers messages as they arrive/);
    assert.doesNotMatch(described, /next turn|no listener/);
  };

  const first = spawnCli(['run', '--name', 'gem', 'copilot'], w.env);
  try {
    try {
      const pid = await waitReady();
      await hidePidPlaceholder(pid);
      const sent = await sendMessage(self, 'copilot:gem', 'before any prompt');
      assert.equal(sent.ok, true, sent.ok ? '' : sent.error);
      assert.equal(w.readLog().some((entry) => entry.method === 'session/prompt' && JSON.stringify(entry.params).includes('before any prompt')), true);
      first.child.stdin.end();
      await first.done;
    } finally {
      if (first.child.exitCode === null) first.child.kill('SIGKILL');
    }

    const resumed = spawnCli(['run', '--name', 'gem', 'copilot'], w.env);
    try {
      const pid = await waitReady();
      await hidePidPlaceholder(pid);
      const sent = await sendMessage(self, 'copilot:gem', 'after restart');
      assert.equal(sent.ok, true, sent.ok ? '' : sent.error);
      resumed.child.stdin.end();
      await resumed.done;
    } finally {
      if (resumed.child.exitCode === null) resumed.child.kill('SIGKILL');
    }

    const explicit = spawnCli(['run', 'copilot', '--resume', 'sess-keep'], w.env);
    try {
      await waitReady();
      const resolved = await waitFor(() => {
        clearProcessListCache();
        const found = resolvePeer('copilot:gem', listPeers());
        return 'peer' in found && found.peer.id === peerId && isPeerAlive(found.peer) ? found : undefined;
      }, 60_000);
      assert.equal(resolved.peer.id, peerId);
      const sent = await sendMessage(self, 'copilot:gem', 'after explicit resume');
      assert.equal(sent.ok, true, sent.ok ? '' : sent.error);
      explicit.child.stdin.end();
      await explicit.done;
    } finally {
      if (explicit.child.exitCode === null) explicit.child.kill('SIGKILL');
    }
  } finally {
    if (previousAbort === undefined) delete process.env.TELEPATHY_CONFIRM_ABORT_MS;
    else process.env.TELEPATHY_CONFIRM_ABORT_MS = previousAbort;
    if (previousGrace === undefined) delete process.env.TELEPATHY_CONFIRM_GRACE_MS;
    else process.env.TELEPATHY_CONFIRM_GRACE_MS = previousGrace;
    w.restore();
  }
});

test('an ambiguous live Copilot name is not reported as an offline kept session', async () => {
  const w = world();
  const liveA = fakeAgent();
  const liveB = fakeAgent();
  const dead = fakeAgent();
  try {
    await killAndWait(dead);
    registerSession('copilot', dead.pid, { sessionId: 'sess-old', cwd: '/work', source: 'hook' });
    registerStableName('copilot', 'copilot-sess-old', 'tpn20');
    registerSession('copilot', liveA.pid, { sessionId: 'sess-live-a', cwd: '/work', source: 'plugin' });
    registerSession('copilot', liveB.pid, { sessionId: 'sess-live-b', cwd: '/work', source: 'plugin' });
    registerStableName('copilot', 'copilot-sess-live-a', 'tpn20');
    registerStableName('copilot', 'copilot-sess-live-b', 'tpn20');
    const self = sender();
    const sent = await sendMessage(self, 'copilot:tpn20', 'which one');
    assert.equal(sent.ok, false);
    if (sent.ok) return;
    assert.match(sent.error, /matches 2 sessions/);
    assert.match(sent.error, /copilot-sess-live-a/);
    assert.match(sent.error, /copilot-sess-live-b/);
    assert.doesNotMatch(sent.error, /offline|sess-old/);
  } finally {
    await killAndWait(liveA);
    await killAndWait(liveB);
    w.restore();
  }
});

test('claimPluginSession follows npm Copilot to the real child and hides the launcher', async () => {
  const w = world();
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'um-copilot-tree-'));
  const shim = path.join(base, 'node_modules', '.bin', 'copilot');
  const real = path.join(base, 'node_modules', '@github', 'copilot', 'index.js');
  const server = path.join(base, 'telepathy', 'server.mjs');
  fs.mkdirSync(path.dirname(shim), { recursive: true });
  fs.mkdirSync(path.dirname(real), { recursive: true });
  fs.mkdirSync(path.dirname(server), { recursive: true });
  fs.writeFileSync(
    shim,
    `const { spawn } = require('node:child_process');\nconst child = spawn(process.execPath, [process.argv[2], process.argv[3]], { stdio: 'ignore' });\nprocess.on('SIGTERM', () => { child.kill('SIGTERM'); process.exit(0); });\nsetInterval(() => {}, 1 << 30);\n`,
  );
  fs.writeFileSync(
    real,
    `const { spawn } = require('node:child_process');\nconst child = spawn(process.execPath, [process.argv[2]], { stdio: 'ignore' });\nprocess.on('SIGTERM', () => { child.kill('SIGTERM'); process.exit(0); });\nsetInterval(() => {}, 1 << 30);\n`,
  );
  fs.writeFileSync(server, 'setInterval(() => {}, 1 << 30);\n');
  const launcher = spawn(process.execPath, [shim, real, server], { stdio: 'ignore' });
  const killTree = () => {
    clearProcessListCache();
    if (!launcher.pid) return;
    for (const pid of descendantPids(launcher.pid)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // already gone
      }
    }
  };
  try {
    const realPid = await waitFor(() => {
      if (!launcher.pid) return undefined;
      clearProcessListCache();
      const resolved = resolveCopilotPid(launcher.pid);
      return resolved !== launcher.pid && descendantPids(launcher.pid).length >= 3 ? resolved : undefined;
    }, 8000);
    registerPresence('copilot', realPid, {});
    registerStableName('copilot', `copilot-${realPid}`, 'tpn20');
    const id = claimPluginSession('copilot', launcher.pid as number, 'sess-npm', '/work', 'tpn20');
    assert.equal(id, 'copilot-sess-npm');
    const owners = JSON.parse(fs.readFileSync(path.join(peerDir(id), 'owners.json'), 'utf8')) as { pid: number }[];
    assert.deepEqual(owners.map((owner) => owner.pid), [realPid]);
    const launcherLink = JSON.parse(fs.readFileSync(path.join(peerDir(`copilot-${launcher.pid}`), 'link.json'), 'utf8')) as { id?: string };
    const realLink = JSON.parse(fs.readFileSync(path.join(peerDir(`copilot-${realPid}`), 'link.json'), 'utf8')) as { id?: string };
    assert.equal(launcherLink.id, id);
    assert.equal(realLink.id, id);
    const listed = listPeers().filter((peer) => peer.agent === 'copilot');
    assert.deepEqual(listed.map((peer) => peer.id), [id]);
    assert.equal(listed[0]?.duplicate, false);
    assert.equal(listed[0]?.stableName, 'tpn20');
    registerSession('copilot', realPid, { sessionId: 'sess-npm', cwd: '/work', source: 'hook' });
    const afterHook = JSON.parse(fs.readFileSync(path.join(peerDir(id), 'owners.json'), 'utf8')) as { pid: number }[];
    assert.deepEqual(afterHook.map((owner) => owner.pid), [realPid]);
    assert.equal(readPeer(id)?.duplicate, false);
  } finally {
    killTree();
    fs.rmSync(base, { recursive: true, force: true });
    w.restore();
  }
});

test('a named Copilot run says when an empty session could not be resumed', async () => {
  const w = world({ FAKE_ACP_SESSION_ID: 'sess-empty' });
  const first = spawnCli(['run', '--name', 'gem', 'copilot'], w.env);
  try {
    await waitFor(() => (first.out().includes('session sess-empty') ? true : undefined));
    await waitFor(() => (fs.existsSync(path.join(w.sb.home, 'peers', 'copilot-h-gem', 'harness-session.json')) ? true : undefined));
    first.child.stdin.end();
    await first.done;
  } finally {
    if (first.child.exitCode === null) first.child.kill('SIGKILL');
  }
  const second = spawnCli(['run', '--name', 'gem', 'copilot'], {
    ...w.env,
    FAKE_ACP_LOAD_FAIL: '1',
    FAKE_ACP_SESSION_ID: 'sess-new',
  });
  try {
    await waitFor(() => (second.err().includes('does not save a session') ? true : undefined));
    assert.match(second.err(), /sess-empty/);
    assert.match(second.err(), /sess-new/);
    assert.match(second.out(), /session sess-new/);
    const methods = second.out() ? w.readLog().map((entry) => entry.method) : [];
    assert.ok(methods.includes('session/load'), JSON.stringify(w.readLog()));
    assert.ok(methods.includes('session/new'));
  } finally {
    if (second.child.exitCode === null) second.child.kill('SIGKILL');
    w.restore();
  }
});
