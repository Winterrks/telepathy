import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import type { Agent } from '../src/core/agents.ts';
import { nameSuffix } from '../src/core/peers.ts';

export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const DIST = path.join(ROOT, 'plugin', 'dist');
const FAKE_CODEX = path.join(ROOT, 'test', 'fixtures', 'fake-codex.mjs');

export interface Sandbox {
  home: string;
  codexHome: string;
  codexLog: string;
  /** JSON process list `listPeers` reads instead of scanning `ps` for Codex TUIs. */
  codexProcs: string;
  env: Record<string, string>;
  cleanup: () => void;
}

/** An isolated state dir plus a fake `codex` binary, so tests never touch the real ~/.claude or ~/.codex. */
export function makeSandbox(): Sandbox {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'um-test-'));
  const home = path.join(base, 'state');
  const codexHome = path.join(base, 'codex-home');
  const codexLog = path.join(base, 'codex-calls.jsonl');
  const codexProcs = path.join(base, 'codex-procs.json');
  const previousProcs = process.env.TELEPATHY_CODEX_PROCS;
  const previousAuto = process.env.TELEPATHY_AUTO_UPDATE;
  const previousSandbox = process.env.TELEPATHY_SANDBOX;
  process.env.TELEPATHY_AUTO_UPDATE = '0';
  process.env.TELEPATHY_SANDBOX = '1';
  fs.mkdirSync(codexHome, { recursive: true });
  fs.writeFileSync(codexProcs, '[]');
  fs.chmodSync(FAKE_CODEX, 0o755);
  process.env.TELEPATHY_CODEX_PROCS = codexProcs;
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    TELEPATHY_HOME: home,
    TELEPATHY_CODEX_BIN: FAKE_CODEX,
    FAKE_CODEX_LOG: codexLog,
    TELEPATHY_CODEX_PROCS: codexProcs,
    CODEX_HOME: codexHome,
    CLAUDE_CONFIG_DIR: path.join(base, 'claude-config'),
    // Other agents' installs are found under the home folder; keep the real ones out of the tests.
    HOME: path.join(base, 'home'),
    XDG_CACHE_HOME: path.join(base, 'home', '.cache'),
    XDG_DATA_HOME: path.join(base, 'home', '.local', 'share'),
  };
  delete env.TELEPATHY_AGENT_PID;
  delete env.TELEPATHY_DEBUG;
  delete env.COPILOT_HOME;
  // A suite started inside a live host inherits that host's delivery channel. A sandboxed server
  // would post the test's messages into the real session. These are the variables telepathy reads
  // when it delivers into a running host: Claude's inbox socket, and Antigravity's agentapi binary.
  for (const key of ['CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN', 'ANTIGRAVITY_AGENTAPI_EXE']) {
    delete env[key];
  }
  // Production waits for a transcript. Tests assert the route's own status unless they opt in.
  env.TELEPATHY_CONFIRM_WAIT = '0';
  env.TELEPATHY_SANDBOX = '1';
  // The web lifecycle tests turn on automatic startup. Other tests create hundreds of short-lived
  // homes and should not leave a detached browser service behind in each.
  env.TELEPATHY_WEB_AUTOSTART = '0';
  for (const key of [
    'TELEPATHY_CONFIRM_ABORT_MS',
    'TELEPATHY_CONFIRM_GRACE_MS',
    'TELEPATHY_CONFIRM_POLL_MS',
    'TELEPATHY_TRANSCRIPT_DIR',
    'TELEPATHY_HOLD_REPOST_DELAY_MS',
    'TELEPATHY_TRANSIENT_CHILD_MS',
  ]) {
    delete env[key];
    delete process.env[key];
  }
  process.env.TELEPATHY_CONFIRM_WAIT = '0';
  return {
    home,
    codexHome,
    codexLog,
    codexProcs,
    env,
    cleanup: () => {
      fs.rmSync(base, { recursive: true, force: true });
      if (previousProcs === undefined) delete process.env.TELEPATHY_CODEX_PROCS;
      else process.env.TELEPATHY_CODEX_PROCS = previousProcs;
      if (previousAuto === undefined) delete process.env.TELEPATHY_AUTO_UPDATE;
      else process.env.TELEPATHY_AUTO_UPDATE = previousAuto;
      if (previousSandbox === undefined) delete process.env.TELEPATHY_SANDBOX;
      else process.env.TELEPATHY_SANDBOX = previousSandbox;
    },
  };
}

/** Replaces the Codex TUI scan. `args` is the command line `ps` would have shown. */
export function setCodexProcs(
  sb: Sandbox,
  procs: { pid: number; args: string; cwd?: string; start?: string; parent?: string; ppid?: number; codexHome?: string }[],
): void {
  fs.writeFileSync(sb.codexProcs, JSON.stringify(procs));
}

export function codexCalls(sb: Sandbox): { argv: string[]; codexHome: string | null }[] {
  if (!fs.existsSync(sb.codexLog)) return [];
  return fs.readFileSync(sb.codexLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

/** The address a non-Claude session in `folder` goes by: `codex:auth-c3f`. Its key is the pid, or a Codex thread id. */
export const named = (agent: Agent, folder: string, key: number | string) => `${agent}:${folder}-${nameSuffix(agent, key)}`;

/** A live process standing in for a `claude` or `codex` agent process; its pid is the session identity. */
export function fakeAgent(...args: string[]): ChildProcess & { pid: number } {
  // Extra arguments go after `--`, so a stand-in for `claude --input-format stream-json` shows them in `ps`.
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)', ...(args.length ? ['--', ...args] : [])], {
    stdio: 'ignore',
  });
  return child as ChildProcess & { pid: number };
}

/**
 * A stand-in for a process hosting Codex threads (the app-server daemon): it holds each thread's writer lock open,
 * as Codex does while the thread is loaded.
 */
export function fakeCodexHost(codexHome: string, ...threads: string[]): ChildProcess & { pid: number } {
  const dir = path.join(codexHome, 'thread-writer-locks');
  fs.mkdirSync(dir, { recursive: true });
  const locks = threads.map((t) => path.join(dir, `${t}.lock`));
  const script = `const fs = require('fs'); for (const f of ${JSON.stringify(locks)}) fs.openSync(f, 'a'); process.stdout.write('ok\\n'); setInterval(() => {}, 1 << 30)`;
  const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'ignore'] });
  return child as ChildProcess & { pid: number };
}

/** Resolves once a fakeCodexHost holds its locks. */
export const hostReady = (child: ChildProcess) => new Promise<void>((resolve) => child.stdout?.once('data', () => resolve()));

export async function killAndWait(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    child.once('exit', () => resolve());
    child.kill('SIGKILL');
  });
}

export async function connectServer(
  sb: Sandbox,
  agent: Agent,
  agentPid: number,
  cwd = ROOT,
  clientOptions?: ConstructorParameters<typeof Client>[1],
  extraEnv?: Record<string, string>,
) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(DIST, 'server.mjs'), '--agent', agent],
    env: { ...sb.env, TELEPATHY_AGENT_PID: String(agentPid), ...extraEnv },
    cwd,
    stderr: 'pipe',
  });
  const client = new Client({ name: `test-${agent}`, version: '1.0.0' }, clientOptions);
  await client.connect(transport);
  return client;
}

export function toolText(result: { content?: unknown }): string {
  const content = (result.content ?? []) as { type: string; text?: string }[];
  return content.map((c) => c.text ?? '').join('\n');
}

/** Runs a hook the way the agents do: JSON on stdin, output on stdout (and for some, stderr plus exit code). */
export function runHook(sb: Sandbox, agent: Agent, agentPid: number, event: string, input: object, ...extra: string[]) {
  const res = spawnSync(process.execPath, [path.join(DIST, 'hook.mjs'), '--agent', agent, event, ...extra], {
    input: JSON.stringify(input),
    env: { ...sb.env, TELEPATHY_AGENT_PID: String(agentPid) },
    encoding: 'utf8',
  });
  return { status: res.status, stdout: res.stdout.trim(), stderr: res.stderr.trim() };
}

export async function waitFor<T>(fn: () => T | undefined, timeoutMs = 15_000, stepMs = 50): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, stepMs));
  }
}
