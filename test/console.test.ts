import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { SessionSettings } from '../src/agent/configure.ts';
import { transcriptPart } from '../src/agent/console.ts';
import { spawnCli } from './bridge-helpers.ts';
import { connectServer, fakeAgent, killAndWait, makeSandbox, ROOT, runHook, type Sandbox, toolText, waitFor } from './helpers.ts';

describe('live ACP choices', () => {
  test('uses the effort selector returned by the new model and never resets mode', async () => {
    const choices = (model: string, level: string) => ({
      configOptions: [
        { id: 'perm', category: 'mode', currentValue: 'plan', options: [{ value: 'auto' }, { value: 'plan' }] },
        { id: 'engine', category: 'model', currentValue: model, options: [{ group: 'Models', options: [{ value: 'one' }, { value: 'two' }] }] },
        { id: model + '-effort', category: 'thought_level', currentValue: level, options: [{ value: model === 'one' ? 'low' : 'high' }] },
      ],
    });
    const calls: unknown[] = [];
    const settings = new SessionSettings(async (method, params) => {
      calls.push([method, params]);
      return choices('two', 'high');
    }, 'session', choices('one', 'low'));
    await settings.apply({ model: 'two', effort: 'high' });
    assert.deepEqual(calls, [
      ['session/set_config_option', { sessionId: 'session', configId: 'engine', value: 'two' }],
      ['session/set_config_option', { sessionId: 'session', configId: 'two-effort', value: 'high' }],
    ]);
    assert.equal(settings.offer.mode?.current, 'plan');
    settings.update(choices('one', 'low'));
    assert.equal(settings.offer.model?.current, 'one');
    await assert.rejects(settings.apply({ effort: 'high' }), /not one of low/);
    await assert.rejects(settings.apply({ model: 'missing' }), /no model matches/);
    assert.equal(calls.length, 2);
  });

  test('legacy model lists support an effort-only change via an advertised model variant', async () => {
    const calls: unknown[] = [];
    const models = ['book[effort=low,fast=true]', 'book[effort=high,fast=false]', 'book[effort=high,fast=true]'];
    const settings = new SessionSettings(async (method, params) => { calls.push([method, params]); return {}; }, 'one', {
      models: { currentModelId: models[0], availableModels: models.map((modelId) => ({ modelId })) },
    });
    await settings.apply({ effort: 'high' });
    assert.deepEqual(calls, [['session/set_model', { sessionId: 'one', modelId: models[2] }]]);
    assert.equal(settings.offer.model?.current, models[2]);
    await assert.rejects(settings.apply({ effort: 'ultra' }), /not available/);
    const fixed = new SessionSettings(async () => assert.fail('No selector'), 's', {});
    await assert.rejects(fixed.apply({ effort: 'low' }), /no effort setting/);
    await assert.rejects(fixed.apply({ model: 'x' }), /does not offer a model/);
  });

  test('a rejected selector keeps the confirmed value and reports partial changes', async () => {
    const settings = new SessionSettings(async () => ({}), 's', {
      configOptions: [
        { id: 'model', currentValue: 'one', options: [{ value: 'one' }, { value: 'two' }] },
        { id: 'effort', currentValue: 'low', options: [{ value: 'low' }] },
      ],
    });
    await assert.rejects(settings.apply({ model: 'two', effort: 'wrong' }), /not one of/);
    assert.equal(settings.offer.model?.current, 'two');
    assert.equal(settings.offer.effort?.current, 'low');
  });

  test('backward and forward transcript paging preserve every UTF-8 character', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-pages-'));
    try {
      const expected = '🤖️ 漢字 ‧ testing\n'.repeat(10_000);
      fs.writeFileSync(path.join(dir, 'transcript.md'), expected);
      let chunk = transcriptPart(dir, {});
      let full = chunk.text;
      assert.ok(chunk.start > 0);
      while (chunk.start) {
        const previous = transcriptPart(dir, { before: chunk.start });
        assert.equal(previous.end, chunk.start);
        full = previous.text + full;
        chunk = previous;
      }
      assert.equal(full, expected);
      full = '';
      for (let after = 0; after < chunk.size;) {
        chunk = transcriptPart(dir, { after });
        full += chunk.text;
        assert.ok(chunk.end > after);
        after = chunk.end;
      }
      assert.equal(full, expected);
      assert.throws(() => transcriptPart(dir, { after: -1 }), /Invalid/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('Telepathy ACP console', () => {
  let sb: Sandbox;
  let bin: string;
  let env: Record<string, string>;
  const cli = (...args: string[]) => spawnSync(process.execPath, [path.join(ROOT, 'cli/dist/telepathy.mjs'), ...args], { env, encoding: 'utf8', timeout: 35_000 });
  const run = (...args: string[]) => {
    const r = cli(...args);
    assert.equal(r.status, 0, r.stderr || String(r.error ?? ''));
    return r.stdout.trim();
  };
  const names = () => JSON.parse(run('agents', '--json')).sessions.map((s: {address: string}) => s.address);
  const logs = () => fs.readFileSync(env.FAKE_HARNESS_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const folder = (name: string) => path.join(sb.home, 'agents', name);
  const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));

  before(() => {
    sb = makeSandbox();
    bin = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-console-'));
    for (const name of ['codex-acp', 'opencode']) {
      fs.writeFileSync(path.join(bin, name), `#!/usr/bin/env node\nprocess.env.FAKE_ARGV0=${JSON.stringify(name)};\nimport(process.env.FAKE_HARNESS_FILE);\n`, { mode: 0o755 });
    }
    for (const opener of ['open', 'xdg-open']) {
      fs.writeFileSync(path.join(bin, opener), `#!/usr/bin/env node\nrequire('node:fs').writeFileSync(process.env.OPENED_PATH, new URL(process.argv[2]).pathname);\n`, { mode: 0o755 });
    }
    env = {
      ...sb.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, OPENED_PATH: path.join(bin, 'opened'),
      FAKE_HARNESS_FILE: path.join(ROOT, 'test/fixtures/fake-harness.mjs'),
      FAKE_HARNESS_LOG: path.join(bin, 'log'), FAKE_ACP_AGENT: '1',
    };
  });

  after(() => {
    cli('web', '--stop');
    if (fs.existsSync(path.join(sb.home, 'agents'))) {
      for (const name of fs.readdirSync(path.join(sb.home, 'agents'))) {
        try {
          const state = read(path.join(folder(name), 'state.json'));
          if (state.status === 'ready') process.kill(state.pid, 'SIGTERM');
        } catch { /* already stopped */ }
      }
    }
    sb.cleanup();
    fs.rmSync(bin, { recursive: true, force: true });
  });

  test('lists installed harnesses and filters without prompting or registering a session', () => {
    const options = JSON.parse(run('list-options', '--environment', 'local', '--harness', 'codex', '--json'));
    assert.deepEqual(options[0].harnesses.map((h: { harness: string }) => h.harness), ['codex']);
    assert.ok(options[0].harnesses[0].models.includes('openai/gpt-5.5'));
    assert.deepEqual(options[0].harnesses[0].efforts, ['low', 'high', 'max']);
    assert.deepEqual(logs().filter((l) => l.method).map((l) => l.method), ['initialize', 'session/new']);
    assert.deepEqual(logs().find((l) => l.method === 'session/new').params.mcpServers, []);
    assert.deepEqual(names(), []);
    assert.match(cli('list-options', 'nope').stderr, /Unknown ACP harness/);
    assert.match(cli('options', '--device', 'somewhere').stderr, /Unknown device/);
  });

  test('a CLI start with no prompt survives its caller, supports live changes and accepts an operator turn', () => {
    assert.match(run('start', 'opencode', '--name', 'work', '--model', 'gpt-5.4'), /telepathy web opencode:work/);
    assert.deepEqual(names(), ['opencode:work']);
    assert.doesNotMatch(JSON.stringify(logs()), /session\/prompt/);
    const state = read(path.join(folder('opencode-work'), 'state.json'));
    assert.match(run('set-model', 'work', '--model', 'opus', '--effort', 'high'), /Applied model anthropic\/claude-opus-5-5, effort high/);
    assert.match(run('send', state.peerId, 'Test the upload.'), /accepted/);
    const prompt = logs().filter((l) => l.method === 'session/prompt');
    assert.equal(prompt.length, 1);
    assert.equal(prompt[0].params.sessionId, state.sessionId);
    assert.equal(prompt[0].params.prompt[0].text, 'Test the upload.');
    assert.equal(logs().filter((l) => l.params?.configId === 'mode').length, 1);
    const rows = JSON.parse(run('agents', '--json')).sessions;
    assert.equal(rows[0].model, 'anthropic/claude-opus-5-5');
    assert.equal(rows[0].effort, 'high');
    assert.match(run('transcript', 'opencode:work'), /## You · .+\n\nTest the upload\./);
    assert.match(cli('set-model', 'work', '--model', 'missing').stderr, /no model matches/);
    assert.match(cli('set-model', 'work').stderr, /Specify a model/);
    assert.match(cli('send', 'work', '  ').stderr, /Enter a message/);
    const count = logs().filter((l) => l.method === 'session/new').length;
    assert.match(run('options', 'opencode', '--json'), /"source": "session"/);
    assert.equal(logs().filter((l) => l.method === 'session/new').length, count);
    // The harness is updated while the agent runs: the listing is what a new agent would get.
    const program = path.join(bin, 'opencode');
    fs.writeFileSync(program, fs.readFileSync(program, 'utf8'));
    assert.match(run('options', 'opencode', '--json'), /"source": "probe"/);
    run('stop-agent', 'work');
  });

test('dashboard and deep links share one local server, enforce authentication and pin tabs to a single launch', async () => {
    run('start', 'opencode', '--name', 'work', '--model', 'opus', 'Test the upload.');
    const home = new URL(run('web', '--no-open'));
    const direct = new URL(run('webui', 'opencode:work', '--no-open'));
    assert.equal(home.hostname, '127.0.0.1');
    assert.equal(direct.origin, home.origin);
    assert.match(direct.pathname, /^\/session\/[a-f0-9]+$/);
    const id = direct.pathname.split('/').at(-1);
    const headers = { 'content-type': 'application/json', authorization: 'Bearer ' + direct.hash.slice(1), origin: home.origin };
    const request = (route: string, data = {}, overrides = {}) => fetch(home.origin + '/api/' + route, {
      method: 'POST', headers: { ...headers, ...overrides }, body: JSON.stringify(data),
    });
    const page = await fetch(direct);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy')!, /frame-ancestors 'none'/);
    assert.match(page.headers.get('cache-control')!, /no-store/);
    const html = await page.text();
    assert.match(html, /id="composer"/);
    assert.equal(html.includes(direct.hash.slice(1)), false);
    assert.equal((await request('list', {}, { authorization: '' })).status, 403);
    assert.equal((await request('send', { id, message: 'blocked' }, { origin: 'https://other.invalid' })).status, 403);
    assert.equal((await request('view', { id: '../../work' })).status, 400);
    assert.equal((await request('view', { id, after: -1 })).status, 400);
    assert.equal((await request('send', { id, message: '' })).status, 400);
    assert.equal((await request('send', { id, message: 'x'.repeat(100_001) })).status, 400);
    assert.equal((await request('model', { id, effort: 'impossible' })).status, 400);
    assert.equal((await request('model', { id, effort: 'max' })).status, 200);
    const list = await (await request('list')).json();
    assert.equal(list.sessions[0].effort, 'max');
    assert.equal(list.sessions[0].id, id);
    assert.equal(list.sessions[0].prompt, undefined);
    const before = await (await request('view', { id })).json();
    assert.doesNotMatch(before.transcript.text, /blocked/);
    assert.equal(before.settings.offer.model.current, 'anthropic/claude-opus-5-5');
    const sent = await request('send', { id, message: 'One more from the browser.' });
    assert.equal(sent.status, 200);
    const after = await (await request('view', { id, after: before.transcript.end })).json();
    assert.match(after.transcript.text, /One more from the browser/);
    assert.doesNotMatch(after.transcript.text, /Test the upload/);
    assert.match(run('stop-agent', 'work'), /Stopped/);
    assert.deepEqual(names(), []);
    run('start-agent', 'opencode', '--name', 'work');
    assert.equal((await request('send', { id, message: 'wrong launch' })).status, 400);
    assert.doesNotMatch(run('transcript', 'work'), /wrong launch/);
    run('web', '--stop');
    assert.deepEqual(names(), ['opencode:work']);
    run('stop-agent', 'work');
  });

  test('foreground MCP starts can wait for the user, and only the parent changes the agent through set_model', async () => {
    const parent = fakeAgent();
    const other = fakeAgent();
    runHook(sb, 'qwen', parent.pid, 'session-start', { session_id: 'boss', cwd: ROOT });
    runHook(sb, 'kimi', other.pid, 'session-start', { session_id: 'observer', cwd: ROOT });
    const owner = await connectServer(sb, 'qwen', parent.pid, ROOT, undefined, env);
    const foreign = await connectServer(sb, 'kimi', other.pid, ROOT, undefined, env);
    try {
      assert.match(owner.getInstructions()!, /list_options/);
      assert.match(owner.getInstructions()!, /telepathy web <address>/);
      const opts = await owner.callTool({ name: 'list_options', arguments: { harness: 'opencode', device: 'local' } });
      assert.match(toolText(opts), /anthropic\/claude-opus-5-5/);
      const count = logs().filter((l) => l.method === 'session/prompt').length;
      const started = await owner.callTool({ name: 'start_agent', arguments: { harness: 'opencode', description: 'Talk directly', foreground: true } });
      assert.match(toolText(started), /Opened opencode:talk-directly in the local browser/);
      assert.doesNotMatch(toolText(started), /127\.0\.0\.1/);
      const row = JSON.parse(run('agents', '--json')).sessions[0];
      assert.deepEqual(names(), ['opencode:talk-directly'], 'no other plugin peers in this list');
      assert.equal(fs.readFileSync(env.OPENED_PATH, 'utf8'), '/session/' + row.id);
      assert.equal(logs().filter((l) => l.method === 'session/prompt').length, count);
      const args = { name: 'set_model', arguments: { agent: row.address, model: 'gpt-5.5', effort: 'high' } };
      assert.equal((await foreign.callTool(args)).isError, true);
      assert.match(toolText(await owner.callTool(args)), /Applied model openai\/gpt-5.5, effort high/);
      run('send', row.ref, 'First prompt from user.');
      assert.match(run('transcript', row.address), /First prompt from user\./);
      await owner.callTool({ name: 'stop_agent', arguments: { name: row.address } });
      assert.equal((await owner.callTool(args)).isError, true);
      assert.equal(cli('web', row.address, '--no-open').status, 1);
    } finally {
      await owner.close();
      await foreign.close();
      await killAndWait(parent);
      await killAndWait(other);
      run('web', '--stop');
    }
  });

  test('busy changes are ordered before the next direct prompt and survive subsequent reads', async () => {
    env.FAKE_ACP_HOLD_MS = '3000';
    try { run('start', 'opencode', '--name', 'busy', 'First'); } finally { delete env.FAKE_ACP_HOLD_MS; }
    const dir = folder('opencode-busy');
    assert.match(
      run('set-model', 'busy', 'opus', '--effort', 'high'),
      /Not applied yet: .*model opus and effort high will be set when that turn ends\. Until then it goes on with model \S+ and effort \S+, also for a message/,
    );
    assert.match(run('send', 'busy', 'Second'), /Submitted/);
    await waitFor(() => fs.readFileSync(path.join(dir, 'transcript.md'), 'utf8').includes('Final report 2'));
    const sequence = logs().filter((l) => l.method === 'session/prompt' || l.method === 'session/set_config_option').slice(-4);
    assert.deepEqual(sequence.map((l) => l.params.value ?? l.params.prompt[0].text), ['First', 'anthropic/claude-opus-5-5', 'high', 'Second']);
    assert.equal(read(path.join(dir, 'spec.json')).effort, 'high');
    run('stop-agent', 'busy');
  });

  test('terminal ACP sessions are controllable but non-ACP headless processes stay out', async () => {
    const acp = spawnCli(env, 'run', '--name', 'terminal', 'opencode');
    const other = spawnCli(env, 'run', '--headless', '--name', 'native', 'opencode');
    try {
      await waitFor(() => acp.out().includes('session sess-') && other.out().includes('is up'));
      await waitFor(() => names().includes('opencode:terminal') || undefined);
      assert.deepEqual(names(), ['opencode:terminal']);
      assert.equal(cli('send', 'native', 'wrong session').status, 1);
      run('send', 'terminal', 'Read this please');
      assert.match(run('transcript', 'terminal'), /Read this please/);
      assert.match(run('set-model', 'terminal', '--effort', 'high'), /Applied effort high\. It counts from the agent's next turn/);
    } finally {
      acp.child.kill('SIGTERM');
      other.child.kill('SIGTERM');
      await Promise.all([acp.done, other.done]);
    }
  });

  test('CLI-owned sessions surface permission requests and accept only explicit answers', async () => {
    env.FAKE_ACP_PERMISSION = '1';
    try { run('start', 'opencode', '--name', 'gate', '--mode', 'ask', 'Check this request.'); }
    finally { delete env.FAKE_ACP_PERMISSION; }
    const dir = folder('opencode-gate');
    const question = await waitFor(() => {
      const file = path.join(dir, 'permissions');
      const item = fs.existsSync(file) && fs.readdirSync(file).find((name) => name.endsWith('.json'));
      return item ? read(path.join(file, item)) : undefined;
    });
    const data = JSON.parse(run('agents', '--json'));
    assert.equal(data.sessions[0].status, 'waiting');
    assert.match(cli('answer-permission', 'gate', question.id, 'maybe').stderr, /allow\|deny/);
    assert.match(run('answer-permission', 'gate', question.id, 'allow'), /Allowed request/);
    await waitFor(() => fs.readFileSync(path.join(dir, 'transcript.md'), 'utf8').includes('Final report 1'));
    assert.match(run('set-permission-mode', 'gate', '--allow', 'git status'), /git status/);
    assert.match(run('set-permission-mode', 'gate', '--clear-allow'), /Nothing is allowed/);
    run('stop-agent', 'gate');
  });

  test('a legacy agent uses its existing confirmed inbox, without replacing the process', () => {
    run('start', 'opencode', '--name', 'legacy');
    const file = path.join(folder('opencode-legacy'), 'state.json');
    const before = read(file);
    delete before.control;
    fs.writeFileSync(file, JSON.stringify(before));
    assert.match(cli('set-model', 'legacy', 'opus').stderr, /older host/);
    env.TELEPATHY_CONFIRM_WAIT = '1';
    env.TELEPATHY_CONFIRM_ABORT_MS = '4500';
    env.TELEPATHY_CONFIRM_GRACE_MS = '400';
    try { assert.match(run('send', 'legacy', 'A message to an old host'), /peer inbox/); }
    finally { env.TELEPATHY_CONFIRM_WAIT = '0'; }
    assert.equal(read(file).pid, before.pid);
    assert.match(run('transcript', 'legacy'), /A message to an old host/);
    run('stop-agent', 'legacy');
  });
});
