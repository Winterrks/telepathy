import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { agentFromEnv, isAgentProcess, withoutSessionMarkers } from '../src/core/agents.ts';
import { appendedText, personIsWaiting } from '../src/core/workbuddy.ts';
import { buddyFailed, workbuddyAppOf, workbuddyApps } from '../src/core/workbuddy-cli.ts';
import { connectServer, DIST, fakeAgent, killAndWait, makeSandbox, ROOT, runHook, type Sandbox, toolText, waitFor } from './helpers.ts';

const TASK = '4e4c4847-35b9-4502-bfa6-86f78c317a68';
const OTHER = '8b37a31e-8837-4a0f-8018-9e6d4441ac8b';

describe('recognizing WorkBuddy and CodeBuddy Code', () => {
  const is = (agent: 'workbuddy' | 'codebuddy', comm: string, args = '') => isAgentProcess(agent, comm, () => args);

  test('both WorkBuddy apps are WorkBuddy, and the CLI is CodeBuddy Code', () => {
    assert.equal(is('workbuddy', '/Applications/WorkBuddy AI.app/Contents/MacOS/Electron'), true);
    assert.equal(is('workbuddy', '/Applications/WorkBuddy.app/Contents/MacOS/WorkBuddy'), true);
    assert.equal(is('workbuddy', '/Applications/Other.app/Contents/MacOS/Electron'), false);
    assert.equal(is('codebuddy', '/opt/homebrew/bin/codebuddy'), true);
    assert.equal(is('codebuddy', 'node', 'node /opt/homebrew/bin/codebuddy --acp'), true);
    assert.equal(is('codebuddy', 'node', 'node /opt/homebrew/bin/codebuddy-code'), true);
    assert.equal(is('codebuddy', 'node', 'node /opt/homebrew/bin/cbc -c'), true);
    assert.equal(is('codebuddy', '/Applications/WorkBuddy AI.app/Contents/MacOS/Electron'), false);
  });

  test('a WorkBuddy task carries both sets of variables and is WorkBuddy; what it starts gets neither', () => {
    const env = { PATH: '/bin', WORKBUDDY_STARTUP_PID: '1', CODEBUDDY_PLUGIN_ROOT: '/p', CODEBUDDY_CONFIG_DIR: '/c', CODEBUDDY_DISABLE_CRON: '1' };
    assert.equal(agentFromEnv(env), 'workbuddy');
    assert.equal(agentFromEnv({ CODEBUDDY_PLUGIN_ROOT: '/p' }), 'codebuddy');
    assert.deepEqual(withoutSessionMarkers(env), { PATH: '/bin' });
    // Set by the person, for CodeBuddy Code itself: that one stays.
    assert.deepEqual(withoutSessionMarkers({ CODEBUDDY_CONFIG_DIR: '/c' }), { CODEBUDDY_CONFIG_DIR: '/c' });
  });
});

describe('a WorkBuddy task', () => {
  let sb: Sandbox;
  let app: ReturnType<typeof fakeAgent>;
  let config: string;
  const display = (id: string) => path.join(config, 'user-display', `${id}.json`);
  const transcript = (id: string) => path.join(config, 'projects', 'work', `${id}.jsonl`);
  const peer = (id: string, ...rest: string[]) => path.join(sb.home, 'peers', `workbuddy-${id}`, ...rest);
  const input = (id: string) => ({ session_id: id, cwd: ROOT, transcript_path: transcript(id), hook_event_name: 'Stop' });
  const waits = (id: string) => fs.existsSync(peer(id, 'listener.json'));

  /** The Stop hook as the app runs it: it stays until something ends the wait. */
  function turnEnd(id: string) {
    const child = spawn(process.execPath, [path.join(DIST, 'hook.mjs'), '--agent', 'workbuddy', 'turn-end'], {
      env: { ...sb.env, TELEPATHY_AGENT_PID: String(app.pid) },
    });
    let stdout = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stdin.end(JSON.stringify(input(id)));
    const done = new Promise<string>((resolve) => child.on('close', () => resolve(stdout.trim())));
    return { done, child };
  }
  const waiting = async (id: string) => {
    const hook = turnEnd(id);
    await waitFor(() => waits(id) || undefined);
    return hook;
  };
  const serverFor = () => connectServer(sb, 'workbuddy', app.pid);
  const call = (client: Client, id: string, name: string, args: object = {}) =>
    client.callTool({ name, arguments: args as Record<string, unknown>, _meta: { 'workbuddy.ai/conversationId': id } });

  before(() => {
    sb = makeSandbox();
    config = path.join(path.dirname(sb.home), 'workbuddy');
    sb.env.WORKBUDDY_CONFIG_DIR = config;
    app = fakeAgent();
  });
  beforeEach(() => {
    fs.rmSync(config, { recursive: true, force: true });
    for (const dir of ['user-display', 'logs', 'projects/work']) fs.mkdirSync(path.join(config, dir), { recursive: true });
    for (const id of [TASK, OTHER]) {
      fs.writeFileSync(transcript(id), '');
      runHook(sb, 'workbuddy', app.pid, 'session-start', input(id));
      runHook(sb, 'workbuddy', app.pid, 'inbox', input(id), 'UserPromptSubmit');
    }
  });
  after(async () => {
    await killAndWait(app);
    sb.cleanup();
  });

  test('waits when its turn ends, and a message to it starts the next turn', async () => {
    const hook = await waiting(TASK);
    const client = await serverFor();
    try {
      const listed = toolText(await call(client, OTHER, 'list_peers'));
      assert.match(listed, new RegExp(`This session is workbuddy:\\S+ \\[workbuddy-${OTHER}\\]`));
      assert.match(listed, new RegExp(`workbuddy-${TASK}\\].* · idle$`, 'm'));
      const sent = await call(client, OTHER, 'send_message', { to: `workbuddy-${TASK}`, message: 'The tests are green.' });
      assert.ok(!sent.isError, toolText(sent));
      const answer = JSON.parse(await hook.done);
      assert.equal(answer.decision, 'block');
      assert.match(answer.reason, /The tests are green\./);
      assert.match(answer.reason, /telepathy-id:m-/);
      assert.equal(waits(TASK), false);
    } finally {
      await client.close();
    }
  });

  test('lets go as soon as the person sends something, without an answer of its own', async () => {
    const hook = await waiting(TASK);
    fs.writeFileSync(display(TASK), JSON.stringify({ version: 1, snapshots: [{ blocks: [], pending: { queueItemId: 'q-1' } }] }));
    assert.equal(await hook.done, '');
    assert.equal(waits(TASK), false);
    // Something typed during the turn is queued already when it ends.
    assert.equal(await turnEnd(TASK).done, '');
  });

  test('the stop button ends the wait, and a sender is told at once', async () => {
    const hook = await waiting(TASK);
    fs.appendFileSync(path.join(config, 'logs', 'daemon.log'), `{"message":["begin wb:conversations:cancelByUser arg=\\"${OTHER}\\""]}\n`);
    await new Promise((r) => setTimeout(r, 1300));
    assert.equal(waits(TASK), true, "another task's stop is not this one's");
    fs.appendFileSync(path.join(config, 'logs', 'daemon.log'), `{"message":["begin wb:conversations:cancelByUser arg=\\"${TASK}\\""]}\n`);
    assert.equal(await hook.done, '');
    const client = await serverFor();
    try {
      const sent = await call(client, OTHER, 'send_message', { to: `workbuddy-${TASK}`, message: 'Hello?' });
      assert.equal(sent.isError, true);
      assert.match(toolText(sent), /can't be woken: its turn was stopped/);
      assert.deepEqual(fs.existsSync(peer(TASK, 'inbox')) ? fs.readdirSync(peer(TASK, 'inbox')) : [], []);
    } finally {
      await client.close();
    }
  });

  test('a turn stopped while it works does not wait, and its last tool call does not make it busy again', async () => {
    const stopped = spawn(process.execPath, [path.join(DIST, 'hook.mjs'), '--agent', 'workbuddy', 'turn-end'], {
      env: { ...sb.env, TELEPATHY_AGENT_PID: String(app.pid) },
    });
    stopped.stdin.end(JSON.stringify({ ...input(TASK), stop_reason: 'cancelled' }));
    await new Promise((resolve) => stopped.on('close', resolve));
    assert.equal(waits(TASK), false);
    runHook(sb, 'workbuddy', app.pid, 'inbox', { ...input(TASK), tool_name: 'Bash' }, 'PostToolUse');
    assert.equal(JSON.parse(fs.readFileSync(peer(TASK, 'status.json'), 'utf8')).status, 'idle');
  });

  test('only a Code task waits: Work and scheduled ones end their turns', { skip: spawnSync('sqlite3', ['-version']).status !== 0 }, async () => {
    const db = path.join(config, 'workbuddy.db');
    const sql = (text: string) => assert.equal(spawnSync('sqlite3', [db, text]).status, 0);
    sql('create table sessions (id text, is_background_automation integer, addon_selection text)');
    sql(`insert into sessions values ('${TASK}', null, '{"version":1,"welcomeMode":"working"}')`);
    sql(`insert into sessions values ('${OTHER}', 1, '{"version":1,"welcomeMode":"coding"}')`);
    assert.equal(await turnEnd(TASK).done, '');
    assert.equal(await turnEnd(OTHER).done, '');
    const client = await serverFor();
    try {
      const sent = await call(client, OTHER, 'send_message', { to: `workbuddy-${TASK}`, message: 'Hello?' });
      assert.match(toolText(sent), /it is a Work task/);
      sql(`update sessions set addon_selection = '{"version":1,"welcomeMode":"coding"}' where id = '${TASK}'`);
      const hook = await waiting(TASK);
      hook.child.kill('SIGTERM');
      assert.equal(await hook.done, '');
    } finally {
      await client.close();
    }
  });

  test('so does a turn that the transcript says is over', async () => {
    const hook = await waiting(TASK);
    fs.appendFileSync(transcript(TASK), '{"type":"acp-terminal-state","stopReason":"cancelled"}\n');
    assert.equal(await hook.done, '');
  });

  test('set_waiter turns the waiting off and on for its own task', async () => {
    const hook = await waiting(TASK);
    const client = await serverFor();
    try {
      assert.match(toolText(await call(client, TASK, 'set_waiter', { on: false })), /Waiting is off/);
      assert.equal(await hook.done, '');
      assert.equal(await turnEnd(TASK).done, '');
      const sent = await call(client, OTHER, 'send_message', { to: `workbuddy-${TASK}`, message: 'Are you there?' });
      assert.match(toolText(sent), /turned off in that task \(set_waiter\)/);
      (await waiting(OTHER)).child.kill('SIGTERM');
      assert.match(toolText(await call(client, TASK, 'set_waiter', { on: true })), /Waiting is on/);
      const again = await waiting(TASK);
      again.child.kill('SIGTERM');
      assert.equal(await again.done, '');
      await waitFor(() => !waits(TASK) || undefined);
    } finally {
      await client.close();
    }
  });

  test('a message during a turn goes in after the next tool call, or keeps the ending turn going', async () => {
    const client = await serverFor();
    try {
      await call(client, OTHER, 'send_message', { to: `workbuddy-${TASK}`, message: 'Mid-turn.' });
      const hook = runHook(sb, 'workbuddy', app.pid, 'inbox', { ...input(TASK), tool_name: 'Bash' }, 'PostToolUse');
      assert.match(JSON.parse(hook.stdout).hookSpecificOutput.additionalContext, /Mid-turn\./);
      await call(client, OTHER, 'send_message', { to: `workbuddy-${TASK}`, message: 'At the end.' });
      assert.match(JSON.parse(await turnEnd(TASK).done).reason, /At the end\./);
    } finally {
      await client.close();
    }
  });

  test('the wait ends with the app', async () => {
    const own = app;
    const hook = await waiting(TASK);
    await killAndWait(own);
    assert.equal(await hook.done, '');
    app = fakeAgent();
  });
});

describe("WorkBuddy's own files", () => {
  let sb: Sandbox;
  before(() => (sb = makeSandbox()));
  after(() => sb.cleanup());

  test('a queue that cannot be read counts as the person waiting', () => {
    const dir = path.join(sb.home, 'wb');
    assert.equal(personIsWaiting(dir, TASK), true, 'no such folder in this version of the app');
    fs.mkdirSync(path.join(dir, 'user-display'), { recursive: true });
    assert.equal(personIsWaiting(dir, TASK), false);
    const write = (text: string) => fs.writeFileSync(path.join(dir, 'user-display', `${TASK}.json`), text);
    write('{"version":1,"snapshots":[]}');
    assert.equal(personIsWaiting(dir, TASK), false);
    write('{"version":2,"snapshots":[]}');
    assert.equal(personIsWaiting(dir, TASK), true);
    write('not json');
    assert.equal(personIsWaiting(dir, TASK), true);
  });

  test('only what is added to a log is read, also after it starts over', () => {
    const file = path.join(sb.home, 'grow.log');
    fs.mkdirSync(sb.home, { recursive: true });
    fs.writeFileSync(file, 'before\n');
    const next = appendedText(file);
    assert.equal(next(), '');
    fs.appendFileSync(file, 'one\n');
    assert.equal(next(), 'one\n');
    fs.writeFileSync(file, 'new\n');
    assert.equal(next(), 'new\n');
    assert.equal(appendedText(undefined)(), '');
  });

  test('the CLI inside each app is found with its own config folder', () => {
    const root = path.join(sb.home, 'Applications');
    const cli = (name: string) => path.join(root, name, 'Contents/Resources/app.asar.unpacked/cli/bin/codebuddy');
    for (const name of ['WorkBuddy AI.app', 'WorkBuddy.app']) {
      fs.mkdirSync(path.dirname(cli(name)), { recursive: true });
      fs.writeFileSync(cli(name), '');
    }
    const apps = workbuddyApps([root]);
    assert.deepEqual(apps.map((a) => path.basename(a.configDir)), ['.workbuddy-ai', '.workbuddy']);
    assert.equal(workbuddyAppOf(path.join(apps[1].configDir, 'plugins/cache/telepathy/telepathy/1.0.0'), apps), apps[1]);
    assert.deepEqual(workbuddyApps([]), []);
    assert.equal(buddyFailed('✔ Successfully installed plugin'), false);
    assert.equal(buddyFailed('✘ Failed to install'), true);
    assert.equal(buddyFailed('Plugin telepathy@telepathy is not installed.'), true);
  });
});

describe('a CodeBuddy Code session', () => {
  const SESSION = '01a2c124-8870-7d9f-bffa-d33775a87959';
  let sb: Sandbox;
  let agent: ReturnType<typeof fakeAgent>;
  let log: string;

  before(() => {
    sb = makeSandbox();
    log = path.join(path.dirname(sb.home), 'codebuddy.jsonl');
  });
  after(() => sb.cleanup());

  /** Its server, with the channel messages it posts, as CodeBuddy's MCP client receives them. */
  async function start(extra: Record<string, string> = {}) {
    agent = fakeAgent();
    fs.writeFileSync(log, '');
    runHook(sb, 'codebuddy', agent.pid, 'session-start', { session_id: SESSION, cwd: ROOT, transcript_path: log });
    const posted: { content: string; meta: { sender: string } }[] = [];
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.join(DIST, 'server.mjs'), '--agent', 'codebuddy'],
      env: { ...sb.env, TELEPATHY_AGENT_PID: String(agent.pid), ...extra },
      cwd: ROOT,
      stderr: 'pipe',
    });
    const client = new Client({ name: 'test-codebuddy', version: '1.0.0' });
    client.fallbackNotificationHandler = async (n) => {
      if (n.method === 'notifications/claude/channel') posted.push(n.params as never);
    };
    await client.connect(transport);
    const listener = path.join(sb.home, 'peers', `codebuddy-${SESSION}`, 'listener.json');
    await waitFor(() => fs.existsSync(listener) || undefined);
    return { client, posted, listener };
  }

  test('gets a message through its channel, as a message of its own', async () => {
    const { client, posted } = await start();
    const other = fakeAgent();
    runHook(sb, 'qwen', other.pid, 'session-start', { session_id: 'sender', cwd: ROOT });
    const sender = await connectServer(sb, 'qwen', other.pid);
    try {
      assert.deepEqual(client.getServerCapabilities()?.experimental, { 'claude/channel': {} });
      await sender.callTool({ name: 'send_message', arguments: { to: `codebuddy-${SESSION}`, message: 'Channel hello.' } });
      await waitFor(() => posted.length || undefined);
      assert.match(posted[0].content, /Channel hello\./);
      assert.match(posted[0].meta.sender, /^qwen:/);
      const hook = runHook(sb, 'codebuddy', agent.pid, 'inbox', { session_id: SESSION, cwd: ROOT, transcript_path: log }, 'UserPromptSubmit');
      assert.equal(hook.stdout, '', 'the hooks do not hand it over a second time');
    } finally {
      await client.close();
      await sender.close();
      await killAndWait(agent);
      await killAndWait(other);
    }
  });

  test('falls back to its hooks when the channel message never shows in the transcript', async () => {
    const { client, posted, listener } = await start({ TELEPATHY_CHANNEL_LAND_MS: '300' });
    const other = fakeAgent();
    runHook(sb, 'qwen', other.pid, 'session-start', { session_id: 'sender-two', cwd: ROOT });
    const sender = await connectServer(sb, 'qwen', other.pid);
    try {
      await sender.callTool({ name: 'send_message', arguments: { to: `codebuddy-${SESSION}`, message: 'Dropped once.' } });
      await waitFor(() => posted.length || undefined);
      await waitFor(() => !fs.existsSync(listener) || undefined);
      const hook = runHook(sb, 'codebuddy', agent.pid, 'inbox', { session_id: SESSION, cwd: ROOT, transcript_path: log }, 'UserPromptSubmit');
      assert.match(JSON.parse(hook.stdout).hookSpecificOutput.additionalContext, /Dropped once\./);
    } finally {
      await client.close();
      await sender.close();
      await killAndWait(agent);
      await killAndWait(other);
    }
  });
});
