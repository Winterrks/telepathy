import assert from 'node:assert/strict';
import { type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { actsLater, restAfterMs, StandingProcesses } from '../src/agent/rest.ts';
import { isAlive, isStillSameProcess, procStart } from '../src/core/proc.ts';
import { connectServer, fakeAgent, killAndWait, makeSandbox, ROOT, runHook, type Sandbox, toolText, waitFor } from './helpers.ts';

const FAKE = path.join(ROOT, 'test', 'fixtures', 'fake-harness.mjs');

describe('what keeps a harness awake', () => {
  // What `ps` shows for a Codex agent: the adapter, Codex from its package, its MCP servers.
  const vendor = '/opt/homebrew/lib/node_modules/@agentclientprotocol/codex-acp/node_modules/@openai/codex-darwin-arm64/vendor/bin';
  const harness = [
    { pid: 10, ppid: 1, command: 'node /opt/homebrew/bin/codex-acp' },
    { pid: 11, ppid: 10, command: `${vendor}/codex app-server` },
    { pid: 12, ppid: 11, command: 'npm exec @example/some-mcp@latest' },
    { pid: 13, ppid: 12, command: 'node /Users/x/.npm/_npx/e7/node_modules/.bin/some-mcp' },
    { pid: 14, ppid: 11, command: 'node ./dist/server.mjs --agent codex' },
  ];
  const standing = () => {
    const known = new StandingProcesses();
    known.note(10, harness);
    return known;
  };

  test("the harness's own processes and MCP servers don't, also when it starts them again for a second thread", () => {
    assert.deepEqual(standing().left(10, harness), []);
    const later = [
      ...harness,
      { pid: 20, ppid: 11, command: `${vendor}/codex-code-mode-host` },
      { pid: 21, ppid: 11, command: 'npm exec @example/some-mcp@latest' },
      { pid: 22, ppid: 21, command: 'node /Users/x/.npm/_npx/e7/node_modules/.bin/some-mcp' },
    ];
    assert.deepEqual(standing().left(10, later), []);
  });

  test('a command the agent left running does, also under a helper of the harness', () => {
    const server = { pid: 30, ppid: 11, command: 'node server.js' };
    assert.deepEqual(standing().left(10, [...harness, server]), ['node server.js']);
    const helper = { pid: 20, ppid: 11, command: `${vendor}/codex-code-mode-host` };
    assert.deepEqual(standing().left(10, [...harness, helper, { pid: 31, ppid: 20, command: 'bash wait.sh 42' }]), ['bash wait.sh 42']);
  });

  test("someone else's processes don't count, and an unreadable process list is not an empty one", () => {
    assert.deepEqual(standing().left(10, [...harness, { pid: 40, ppid: 1, command: 'node server.js' }]), []);
    assert.equal(standing().left(10, []), undefined);
  });

  test('tools that act later by a timer do; the time is a setting that can be off', () => {
    assert.equal(actsLater({ title: 'ScheduleWakeup' }), true);
    assert.equal(actsLater({ title: 'CronCreate (every morning)' }), true);
    assert.equal(actsLater({ title: 'npm run monitor' }), false);
    assert.equal(actsLater({}), false);
    const claude = (toolName: string) => actsLater({ title: 'Look into the failing test', _meta: { claudeCode: { toolName } } });
    for (const tool of ['Agent', 'Task', 'Workflow', 'Monitor']) assert.equal(claude(tool), true, tool);
    for (const tool of ['Bash', 'Read', 'TaskOutput']) assert.equal(claude(tool), false, tool);
    assert.equal(restAfterMs({}), 600_000);
    assert.equal(restAfterMs({ TELEPATHY_AGENT_REST_MS: '5000' }), 5000);
    for (const off of ['off', '0', 'never']) assert.equal(restAfterMs({ TELEPATHY_AGENT_REST_MS: off }), Number.POSITIVE_INFINITY);
  });
});

describe('checking again and again that a process is the same one', () => {
  test('reads the process table once, and still sees at once that it ended', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-ps-'));
    const count = path.join(dir, 'count');
    const ps = path.join(dir, 'ps');
    fs.writeFileSync(ps, `#!/bin/sh\necho x >> ${JSON.stringify(count)}\nexec /bin/ps "$@"\n`);
    fs.chmodSync(ps, 0o755);
    const child = fakeAgent();
    const previous = process.env.TELEPATHY_PS_BIN;
    process.env.TELEPATHY_PS_BIN = ps;
    try {
      await new Promise((resolve) => setTimeout(resolve, 600));
      const start = procStart(child.pid);
      assert.ok(start);
      for (let i = 0; i < 50; i++) assert.equal(isStillSameProcess(child.pid, start), true);
      assert.equal(fs.readFileSync(count, 'utf8').trim().split('\n').length, 1);
      assert.equal(isStillSameProcess(child.pid, 'Mon Jan 1 00:00:00 2001'), false, 'another start time is another process');
      await killAndWait(child);
      assert.equal(isStillSameProcess(child.pid, start), false);
    } finally {
      if (previous === undefined) delete process.env.TELEPATHY_PS_BIN;
      else process.env.TELEPATHY_PS_BIN = previous;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('an agent with nothing to do', () => {
  let sb: Sandbox;
  let bin: string;
  let log: string;
  let parent: ChildProcess & { pid: number };
  let other: ChildProcess & { pid: number };

  before(() => {
    sb = makeSandbox();
    bin = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-rest-bins-'));
    log = path.join(bin, 'harness.jsonl');
    const file = path.join(bin, 'opencode');
    fs.writeFileSync(file, `#!/usr/bin/env node\nprocess.env.FAKE_ARGV0 = 'opencode';\nimport(process.env.FAKE_HARNESS_FILE);\n`);
    fs.chmodSync(file, 0o755);
    parent = fakeAgent();
    other = fakeAgent();
    runHook(sb, 'qwen', parent.pid, 'session-start', { session_id: 'boss', cwd: ROOT });
    runHook(sb, 'qwen', other.pid, 'session-start', { session_id: 'colleague', cwd: ROOT });
  });

  after(async () => {
    await killAndWait(parent);
    await killAndWait(other);
    const agents = path.join(sb.home, 'agents');
    for (const dir of fs.existsSync(agents) ? fs.readdirSync(agents) : []) {
      try {
        process.kill(JSON.parse(fs.readFileSync(path.join(agents, dir, 'state.json'), 'utf8')).pid, 'SIGKILL');
      } catch {
        // stopped already
      }
    }
    sb.cleanup();
    fs.rmSync(bin, { recursive: true, force: true });
  });

  const env = (extra: Record<string, string> = {}) => ({
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    FAKE_HARNESS_FILE: FAKE,
    FAKE_HARNESS_LOG: log,
    FAKE_ACP_AGENT: '1',
    FAKE_ACP_LOAD: '1',
    TELEPATHY_AGENT_REST_MS: '1200',
    ...extra,
  });
  /** A sender that waits for the delivery to be confirmed, as real ones do. The agents' own hosts don't: nobody reads the boss's inbox here. */
  const confirming = { TELEPATHY_CONFIRM_WAIT: '1', TELEPATHY_CONFIRM_ABORT_MS: '15000', TELEPATHY_CONFIRM_GRACE_MS: '300', TELEPATHY_CONFIRM_POLL_MS: '25' };
  const entries = () => fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const calls = (method: string) => entries().filter((entry) => entry.method === method);
  const state = (slug: string) => JSON.parse(fs.readFileSync(path.join(sb.home, 'agents', `opencode-${slug}`, 'state.json'), 'utf8'));
  const transcript = (slug: string) => fs.readFileSync(path.join(sb.home, 'agents', `opencode-${slug}`, 'transcript.md'), 'utf8');
  const reports = (slug: string) => {
    const inbox = path.join(sb.home, 'peers', 'qwen-boss', 'inbox');
    return (fs.existsSync(inbox) ? fs.readdirSync(inbox) : [])
      .filter((file) => file.endsWith('.json'))
      .sort()
      .map((file) => JSON.parse(fs.readFileSync(path.join(inbox, file), 'utf8')))
      .filter((m) => m.from.address === `opencode:${slug}`);
  };
  const start = (client: Awaited<ReturnType<typeof connectServer>>, description: string) =>
    client.callTool({ name: 'start_agent', arguments: { harness: 'opencode', description, prompt: 'Do it.', model: 'gpt-5.5', effort: 'high' } }).then(toolText);
  /** The harness process of the agent that answered `prompt` last. */
  const harnessPid = () => calls('session/prompt').at(-1)!.pid as number;

  test('closes its harness, stays listed, and any session\'s message wakes it in the same conversation with the same settings', async () => {
    const client = await connectServer(sb, 'qwen', parent.pid, ROOT, undefined, env());
    const colleague = await connectServer(sb, 'qwen', other.pid, ROOT, undefined, env(confirming));
    try {
      assert.match(await start(client, 'Nap one'), /^Started opencode:nap-one /);
      await waitFor(() => reports('nap-one').length === 1, 20_000);
      const first = harnessPid();
      const { sessionId, pid } = state('nap-one');
      await waitFor(() => state('nap-one').resting === true && !isAlive(first), 20_000);
      assert.equal(state('nap-one').status, 'ready');
      assert.ok(isAlive(pid), 'the small host stays');
      assert.match(transcript('nap-one'), /— resting: nothing to do for 1 second, so its OpenCode process is closed until the next message/);
      assert.match(toolText(await client.callTool({ name: 'list_peers', arguments: {} })), /- opencode:nap-one \[opencode-h-nap-one\]/);

      const before = calls('session/set_config_option').length;
      const sent = toolText(await colleague.callTool({ name: 'send_message', arguments: { to: 'opencode:nap-one', message: 'One more thing.' } }));
      assert.match(sent, /^Message delivered to opencode:nap-one/);
      assert.equal(calls('session/load').at(-1)!.params.sessionId, sessionId);
      assert.deepEqual(calls('session/set_config_option').slice(before).map((c) => [c.params.configId, c.params.value]), [['mode', 'auto'], ['model', 'openai/gpt-5.5'], ['effort', 'high']]);
      assert.notEqual(harnessPid(), first);
      const prompts = calls('session/prompt').filter((c) => c.params.sessionId === sessionId).map((c) => c.params.prompt[0].text as string);
      assert.equal(prompts.length, 2);
      assert.match(prompts[1], /One more thing\./);
      await waitFor(() => reports('nap-one').length === 2, 20_000);
      assert.equal(reports('nap-one')[1].body, 'Final report 1: all 12 auth tests pass.', 'the replayed conversation is not part of the report');
      assert.equal(state('nap-one').pid, pid);

      // It rests again, and a model change wakes it as a message does.
      const second = harnessPid();
      await waitFor(() => state('nap-one').resting === true && !isAlive(second), 20_000);
      const loads = calls('session/load').length;
      const changed = await client.callTool({ name: 'set_model', arguments: { agent: 'opencode:nap-one', effort: 'low' } });
      assert.ok(!changed.isError, toolText(changed));
      assert.equal(calls('session/load').length, loads + 1);
      assert.deepEqual(calls('session/set_config_option').at(-1)!.params.value, 'low');

      // Stopping one that rests works like any other.
      await waitFor(() => state('nap-one').resting === true, 20_000);
      assert.match(toolText(await client.callTool({ name: 'stop_agent', arguments: { name: 'opencode:nap-one' } })), /^Stopped opencode:nap-one\./);
      assert.equal(state('nap-one').status, 'stopped');
      assert.ok(!isAlive(pid));
    } finally {
      await client.close();
      await colleague.close();
    }
  });

  test('keeps its harness while a command it started is still running', async () => {
    const client = await connectServer(sb, 'qwen', parent.pid, ROOT, undefined, env({ FAKE_ACP_LEAVE_MS: '6000' }));
    try {
      await start(client, 'Nap two');
      await waitFor(() => reports('nap-two').length === 1, 20_000);
      const harness = harnessPid();
      await new Promise((resolve) => setTimeout(resolve, 3500));
      assert.ok(isAlive(harness), 'its command would have ended with it');
      assert.ok(!state('nap-two').resting);
      await waitFor(() => state('nap-two').resting === true && !isAlive(harness), 20_000);
      await client.callTool({ name: 'stop_agent', arguments: { name: 'opencode:nap-two' } });
    } finally {
      await client.close();
    }
  });

  test('stays as it is when the harness can\'t load a saved session, or resting is off', async () => {
    const plain = await connectServer(sb, 'qwen', parent.pid, ROOT, undefined, env({ FAKE_ACP_LOAD: '0' }));
    const off = await connectServer(sb, 'qwen', parent.pid, ROOT, undefined, env({ TELEPATHY_AGENT_REST_MS: 'off' }));
    try {
      await start(plain, 'Nap three');
      await start(off, 'Nap four');
      await waitFor(() => reports('nap-three').length === 1 && reports('nap-four').length === 1, 20_000);
      await new Promise((resolve) => setTimeout(resolve, 3000));
      assert.ok(!state('nap-three').resting);
      assert.ok(!state('nap-four').resting);
      await plain.callTool({ name: 'stop_agent', arguments: { name: 'opencode:nap-three' } });
      await off.callTool({ name: 'stop_agent', arguments: { name: 'opencode:nap-four' } });
    } finally {
      await plain.close();
      await off.close();
    }
  });

  test('that can\'t be woken says so to the sender and to its parent, and is resumable like any stopped agent', async () => {
    const client = await connectServer(sb, 'qwen', parent.pid, ROOT, undefined, env({ FAKE_ACP_LOAD_FAIL: '1' }));
    const colleague = await connectServer(sb, 'qwen', other.pid, ROOT, undefined, env(confirming));
    try {
      await start(client, 'Nap five');
      await waitFor(() => reports('nap-five').length === 1, 20_000);
      await waitFor(() => state('nap-five').resting === true, 20_000);
      const prompts = calls('session/prompt').length;
      const sent = await colleague.callTool({ name: 'send_message', arguments: { to: 'opencode:nap-five', message: 'Hello?' } });
      assert.equal(sent.isError, true, toolText(sent));
      assert.equal(calls('session/prompt').length, prompts, 'no new session that remembers nothing');
      const told = await waitFor(() => reports('nap-five').find((m) => /could not be started again/.test(m.body)), 20_000);
      assert.match(told.body, /^opencode:nap-five stopped: its OpenCode process was closed while it had nothing to do, and could not be started again: it could not load its saved conversation\./);
      await waitFor(() => state('nap-five').status === 'stopped', 20_000);
    } finally {
      await client.close();
      await colleague.close();
    }
    const again = await connectServer(sb, 'qwen', parent.pid, ROOT, undefined, env());
    try {
      const sent = toolText(await again.callTool({ name: 'send_message', arguments: { to: 'opencode:nap-five', message: 'And now?' } }));
      assert.match(sent, /^Resumed opencode:nap-five in its saved OpenCode conversation/);
      await again.callTool({ name: 'stop_agent', arguments: { name: 'opencode:nap-five' } });
    } finally {
      await again.close();
    }
  });
});
