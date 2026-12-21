import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { connectServer, fakeAgent, killAndWait, makeSandbox, ROOT, runHook, type Sandbox, toolText, waitFor } from './helpers.ts';

const ago = Date.now() - 34 * 86400_000;
const old = new Date(ago);
const text = 'Test prompt and output. 你好\n'.repeat(2200);
const cli = path.join(ROOT, 'cli/dist/telepathy.mjs');
const write = (file: string, value: unknown) => fs.writeFileSync(file, JSON.stringify(value));
const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));

function backdate(dir: string) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, item.name);
    if (item.isDirectory()) backdate(file);
    else if (!item.isSymbolicLink()) fs.utimesSync(file, old, old);
  }
  fs.utimesSync(dir, old, old);
}

describe('ACP history without touching user profiles', () => {
  let sb: Sandbox;
  let env: Record<string, string>;
  let bin: string;
  beforeEach(() => {
    sb = makeSandbox();
    bin = path.join(path.dirname(sb.home), 'bin');
    fs.mkdirSync(bin);
    fs.mkdirSync(sb.env.HOME, { recursive: true });
    env = { ...sb.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, HISTORY_TEST: path.join(bin, 'log'),
      FAKE_HARNESS_FILE: path.join(ROOT, 'test/fixtures/fake-harness.mjs'), FAKE_HARNESS_LOG: path.join(bin, 'acp'), FAKE_ACP_AGENT: '1' };
    delete env.TELEPATHY_ORGANIZE_HISTORY;
  });
  afterEach(() => sb.cleanup());
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env, timeout: 20000 });
  const result = (...args: string[]) => {
    const outcome = run(...args, '--json');
    assert.equal(outcome.status, 0, outcome.stderr || outcome.stdout);
    return JSON.parse(outcome.stdout);
  };
  const entry = (slug: string, harness = 'cursor', sessionId = 'fake-session') => {
    const dir = path.join(sb.home, 'agents', harness + '-' + slug);
    fs.mkdirSync(dir, { recursive: true });
    write(path.join(dir, 'spec.json'), {
      slug, harness, cwd: ROOT, description: slug, prompt: 'Task', createdAt: old.toISOString(),
      parent: { agent: 'qwen', id: 'qwen-boss', name: 'Boss', address: 'qwen:boss' },
    });
    write(path.join(dir, 'state.json'), { status: 'stopped', pid: 987654321, sessionId, stoppedAt: old.toISOString() });
    fs.writeFileSync(path.join(dir, 'transcript.md'), text);
    fs.writeFileSync(path.join(dir, 'host.log'), 'small');
    backdate(dir);
    return dir;
  };
  const update = (dir: string, file: string, fields: object) => {
    const name = path.join(dir, file + '.json');
    write(name, { ...read(name), ...fields });
    backdate(dir);
  };
  const harness = (name: string) => {
    fs.writeFileSync(path.join(bin, name), `#!/usr/bin/env node\nprocess.env.FAKE_ARGV0=${JSON.stringify(name)};\nimport(process.env.FAKE_HARNESS_FILE);\n`, { mode: 0o755 });
  };
  const mockOpenCode = () => {
    fs.writeFileSync(path.join(bin, 'opencode'), `#!/usr/bin/env node
const fs=require('node:fs'),args=process.argv.slice(2),file=process.env.HISTORY_TEST;
if (args[0]==='acp') { process.env.FAKE_ARGV0='opencode';import(process.env.FAKE_HARNESS_FILE); }
else if(args[0]==='--standalone' && args[1]==='api') {
const data=JSON.parse(fs.readFileSync(file,'utf8'));
if(args[2]==='PATCH') {
  if(!args[3].endsWith('/'+data.id)) process.exit(1);
  data.time.archived=JSON.parse(args[5]).archived?Date.now():null;
  fs.writeFileSync(file,JSON.stringify(data));
}else console.log(JSON.stringify({data}));
} else process.exit(1);`, { mode: 0o755 });
  };

  test('preview does not mutate, apply compresses only large logs and restore is byte exact', () => {
    const dir = entry('cold');
    const before = fs.readdirSync(dir);
    const preview = result('cleanup');
    assert.equal(preview.counts.planned, 1);
    assert.equal(preview.days, 30);
    assert.deepEqual(fs.readdirSync(dir), before);
    assert.equal(result('cleanup', '--days', '35').counts.planned, 0);
    assert.equal(run('cleanup', '--days', '0', '--apply').status, 1);
    assert.equal(run('cleanup', '--apply', '--dry-run').status, 1);
    const actual = result('cleanup', '--apply');
    assert.equal(actual.counts.changed, 1);
    assert.ok(actual.saved > 0);
    const file = path.join(dir, 'transcript.md');
    assert.equal(fs.existsSync(file), false);
    assert.equal(gunzipSync(fs.readFileSync(file + '.gz')).toString(), text);
    assert.equal(fs.readFileSync(path.join(dir, 'host.log'), 'utf8'), 'small');
    assert.equal(result('cleanup', '--apply').counts.changed, 0);
    assert.equal(result('history', 'restore', preview.rows[0].id, '--apply').counts.changed, 1);
    assert.equal(fs.readFileSync(file, 'utf8'), text);
    assert.deepEqual(fs.readdirSync(dir), before);
    assert.equal(result('cleanup').counts.planned, 0);
  });

  test('protects recent logs, active processes, in-progress resumes, worktrees, open tasks and links', () => {
    const fresh = entry('fresh');
    fs.appendFileSync(path.join(fresh, 'transcript.md'), 'new activity');
    update(entry('active'), 'state', { pid: process.pid });
    update(entry('retained'), 'state', { worktreeKept: true });
    update(entry('working'), 'state', { status: 'ready' });
    const resume = entry('resuming');
    fs.mkdirSync(path.join(resume, 'resuming'));
    backdate(resume);
    const task = entry('with-task');
    fs.mkdirSync(path.join(task, 'task/open'), { recursive: true });
    write(path.join(task, 'task/open/1.json'), { pid: process.pid, taskId: 'running' });
    backdate(task);
    const external = path.join(bin, 'external');
    fs.writeFileSync(external, text);
    const links = entry('linked');
    fs.symlinkSync(external, path.join(links, 'other'));
    backdate(links);
    fs.symlinkSync(links, path.join(sb.home, 'agents', 'fake-link'));
    const res = run('cleanup', '--json', '--apply');
    const { counts, rows } = JSON.parse(res.stdout);
    assert.equal(counts.changed, 0);
    assert.equal(counts.skipped, 6);
    assert.equal(counts.failed, 1);
    assert.equal(rows.length, 7);
    assert.equal(fs.readFileSync(external, 'utf8'), text);
  });

  test('checks the native folder and activity and verifies an OpenCode archive and restoration', () => {
    mockOpenCode();
    const id = 'ses_test1234';
    const dir = entry('history', 'opencode', id);
    const data = { id, time: { updated: ago, idle: ago }, location: { directory: ROOT } };
    for (const item of [{ ...data, id: 'ses_other' }, { ...data, time: { updated: Date.now() } },
      { ...data, time: { updated: ago, busy: ago } }, { ...data, location: { directory: bin } }]) {
      write(env.HISTORY_TEST, item);
      assert.equal(result('cleanup', '--apply').counts.changed, 0);
      assert.deepEqual(read(env.HISTORY_TEST), item);
    }
    write(env.HISTORY_TEST, data);
    assert.equal(result('cleanup').counts.planned, 1);
    assert.deepEqual(read(env.HISTORY_TEST), data);
    assert.equal(result('cleanup', '--apply').counts.changed, 1);
    assert.ok(read(env.HISTORY_TEST).time.archived);
    assert.equal(result('history', 'restore', 'opencode:history', '--apply').counts.changed, 1);
    assert.equal(read(env.HISTORY_TEST).time.archived, null);
    assert.equal(fs.readFileSync(path.join(dir, 'transcript.md'), 'utf8'), text);
  });

  test('Claude probes use session/options without persisting an empty chat', () => {
    harness('claude-agent-acp');
    env.FAKE_ACP_OPTIONS = '1';
    const res = run('list-options', 'claude', '--device', 'local');
    assert.match(res.stdout, /openai\/gpt-5.5/);
    const calls = fs.readFileSync(env.FAKE_HARNESS_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l).method).filter(Boolean);
    assert.deepEqual(calls, ['initialize', 'session/options']);
  });

  test('a previously loaded terminal session never acquires native ownership', () => {
    mockOpenCode();
    const dir = entry('manual', 'opencode', 'ses_manual');
    update(dir, 'spec', { origin: 'run', nativeOwned: false });
    const data = { id: 'ses_manual', time: { updated: ago }, location: { directory: ROOT } };
    write(env.HISTORY_TEST, data);
    assert.equal(result('history', 'organize', '--apply').counts.changed, 0);
    assert.deepEqual(read(env.HISTORY_TEST), data);
  });

  test('a parent send restores the compressed transcript before loading the original conversation', async () => {
    harness('opencode');
    const dir = entry('resume-history', 'opencode', 'sess-original');
    assert.equal(result('cleanup', '--apply').counts.changed, 1);
    const parent = fakeAgent();
    runHook(sb, 'qwen', parent.pid, 'session-start', { session_id: 'boss', cwd: ROOT });
    const client = await connectServer(sb, 'qwen', parent.pid, ROOT, undefined, env);
    try {
      const sent = await client.callTool({ name: 'send_message', arguments: { to: 'opencode:resume-history', message: 'Continue.' } });
      assert.match(toolText(sent), /^Resumed opencode:resume-history/);
      const file = path.join(dir, 'transcript.md');
      await waitFor(() => fs.readFileSync(file, 'utf8').includes('Continue.'));
      assert.ok(fs.readFileSync(file, 'utf8').startsWith(text));
      assert.equal(read(path.join(dir, 'state.json')).sessionId, 'sess-original');
    } finally {
      await client.callTool({ name: 'stop_agent', arguments: { name: 'opencode:resume-history' } });
      await client.close();
      await killAndWait(parent);
    }
  });

  test('a new start compacts only eligible owned records, at most daily, and honors opt-out', () => {
    harness('opencode');
    const before = entry('before');
    const current = entry('current');
    update(current, 'spec', { nativeOwned: true });
    const first = run('start', 'opencode', '--name', 'fresh');
    assert.equal(first.status, 0, first.stderr);
    try {
      assert.equal(fs.existsSync(path.join(before, 'transcript.md')), true);
      assert.equal(fs.existsSync(path.join(current, 'transcript.md.gz')), true);
      const stamp = read(path.join(sb.home, 'history-check.json'));
      assert.equal(stamp.changed, 1);
      const next = entry('next');
      update(next, 'spec', { nativeOwned: true });
      assert.equal(run('start', 'opencode', '--name', 'also').status, 0);
      assert.equal(fs.existsSync(path.join(next, 'transcript.md')), true);
      assert.equal(run('config', 'cleanup-days', 'off').status, 0);
      assert.equal(run('config', 'organize-history', 'off').status, 0);
      assert.equal(run('config', 'cleanup-days', '0').status, 1);
      assert.equal(read(path.join(sb.home, 'config.json')).cleanupDays, null);
      fs.rmSync(path.join(sb.home, 'history-check.json'));
      assert.equal(run('start', 'opencode', '--name', 'skip').status, 0);
      assert.equal(fs.existsSync(path.join(next, 'transcript.md')), true);
      assert.equal(fs.existsSync(path.join(sb.home, 'history-check.json')), false);
    } finally {
      for (const name of ['fresh', 'also', 'skip']) run('stop-agent', name);
    }
  });

  test('reuse preserves the previous record and a fresh OpenCode ACP launch is archived without stopping', async () => {
    mockOpenCode();
    const id = 'ses_new123';
    env.FAKE_ACP_SESSION_ID = id;
    const prev = entry('reuse', 'opencode', 'ses_prev');
    const prior = read(path.join(prev, 'spec.json'));
    write(env.HISTORY_TEST, { id, time: { updated: Date.now() }, location: { directory: ROOT } });
    const first = run('start', 'opencode', '--name', 'reuse');
    assert.equal(first.status, 0, first.stderr);
    try {
      await waitFor(() => read(env.HISTORY_TEST).time.archived);
      assert.equal(read(path.join(prev, 'state.json')).status, 'ready');
      const oldRoot = path.join(sb.home, 'retired-agents');
      const folders = fs.readdirSync(oldRoot);
      assert.equal(folders.length, 1);
      assert.deepEqual(read(path.join(oldRoot, folders[0], 'spec.json')), prior);
      assert.equal(fs.readFileSync(path.join(oldRoot, folders[0], 'transcript.md'), 'utf8'), text);
      assert.equal(run('send', 'opencode:reuse', 'Continue working').status, 0);
      assert.equal(read(path.join(prev, 'state.json')).sessionId, id);
    } finally { run('stop-agent', 'reuse'); }
  });

  test('an archived log with a bad checksum never replaces the user’s history', () => {
    const dir = entry('broken');
    assert.equal(result('cleanup', '--apply').counts.changed, 1);
    const file = path.join(dir, 'transcript.md.gz');
    fs.truncateSync(file, 8);
    const r = run('history', 'restore', 'cursor:broken', '--apply', '--json');
    assert.equal(r.status, 1);
    assert.equal(fs.existsSync(file), true);
    assert.equal(fs.existsSync(path.join(dir, 'transcript.md')), false);
    assert.equal(fs.existsSync(path.join(dir, 'history.json')), true);
  });

  test('Codex moves only its own ungrouped threads and skips loaded threads and descendants during archive', () => {
    fs.mkdirSync(path.join(sb.codexHome, 'thread-writer-locks'));
    fs.writeFileSync(path.join(bin, 'codex'), `#!/usr/bin/env node
if(process.argv[3]==='proxy') process.exit(1);
const fs=require('node:fs'),file=process.env.HISTORY_TEST;
const db=JSON.parse(fs.readFileSync(file));
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const {id,method,params}=JSON.parse(line);
 if(id==null)return;
 let result={};
 if(method==='thread/read')result={thread:db.thread};
 if(method==='thread/list')result={data:db.children};
 if(method==='threadSection/list')result={data:db.sections};
 if(method==='threadSection/create'){const section={id:'fixture-section',name:params.name};db.sections.push(section);result={section}}
 if(method==='thread/section/move')db.thread.section=db.sections.find(s=>s.id===params.sectionId);
 if(method==='thread/archive')db.thread.path='/archive/archived_sessions/file.jsonl';
 if(method==='thread/unarchive'){db.thread.path='/active/sessions/file.jsonl';result={thread:db.thread}}
 if(!['thread/read','thread/list','threadSection/list','initialize'].includes(method))fs.writeFileSync(file,JSON.stringify(db));
 process.stdout.write(JSON.stringify({id,result})+'\\n')
});`, { mode: 0o755 });
    const id = '00000000-0000-7000-8000-000000000001';
    const dir = entry('codex-case', 'codex', id);
    const thread = { id, originator: 'telepathy', cwd: ROOT, updatedAt: Math.floor(ago / 1000), path: '/active/sessions/file.jsonl', status: { type: 'notLoaded' } };
    for (const changes of [{ originator: 'unrelated' }, { section: { id: 'my-section', name: 'Keep' } }, { parentThreadId: 'owner' }]) {
      const fixture = { thread: { ...thread, ...changes }, sections: [], children: [] };
      write(env.HISTORY_TEST, fixture);
      assert.equal(result('history', 'organize', '--apply').counts.skipped, 1);
      assert.deepEqual(read(env.HISTORY_TEST), fixture);
    }
    write(env.HISTORY_TEST, { thread, sections: [], children: [] });
    assert.equal(result('history', 'organize', '--apply').counts.changed, 1);
    const moved = read(env.HISTORY_TEST);
    assert.equal(moved.thread.section.name, 'Telepathy');
    assert.equal(result('history', 'organize', '--apply').counts.unchanged, 1);
    write(env.HISTORY_TEST, { ...moved, children: ['child'] });
    assert.equal(result('cleanup', '--apply').counts.skipped, 1);
    write(env.HISTORY_TEST, { ...moved, thread: { ...moved.thread, status: { type: 'active' } } });
    assert.equal(result('cleanup', '--apply').counts.skipped, 1);
    write(env.HISTORY_TEST, moved);
    assert.equal(result('cleanup', '--apply').counts.changed, 1);
    assert.match(read(env.HISTORY_TEST).thread.path, /archived_sessions/);
    assert.equal(read(path.join(dir, 'history.json')).restoreNative, true);
    assert.equal(result('history', 'restore', 'codex:codex-case', '--apply').counts.changed, 1);
    assert.equal(read(env.HISTORY_TEST).thread.path, thread.path);
    assert.equal(fs.readFileSync(path.join(dir, 'transcript.md'), 'utf8'), text);
  });

  test('interruption after a native archive leaves enough information to undo it without replacing the log', () => {
    mockOpenCode();
    const id = 'ses_interrupted';
    const dir = entry('interrupted', 'opencode', id);
    // Simulate process loss after the API acknowledged the archive but before compression.
    write(path.join(dir, 'history.json'), { sessionId: id, restoreNative: true, archivedAt: new Date().toISOString() });
    write(env.HISTORY_TEST, { id, time: { archived: Date.now(), updated: ago }, location: { directory: ROOT } });
    assert.equal(result('history', 'restore', 'opencode:interrupted', '--apply').counts.changed, 1);
    assert.equal(read(env.HISTORY_TEST).time.archived, null);
    assert.equal(fs.readFileSync(path.join(dir, 'transcript.md'), 'utf8'), text);
  });

});
