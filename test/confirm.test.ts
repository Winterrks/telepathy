import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { beginToolCall, confirmAbortMs, confirmDelivery, confirmGraceMs, confirmWindow, endToolCall, transcriptHasMarker } from '../src/core/confirm.ts';
import { sendMessage } from '../src/core/deliver.ts';
import { claimInbox, messageMarker, type Message, writeToInbox } from '../src/core/messages.ts';
import { archiveDir, inboxDir, withdrawnDir } from '../src/core/paths.ts';
import { readPeer, registerPresence, registerSession } from '../src/core/peers.ts';
import { fakeAgent, killAndWait, makeSandbox, type Sandbox, waitFor } from './helpers.ts';

describe('transcript confirmation', () => {
  let sb: Sandbox;
  const agents: ReturnType<typeof fakeAgent>[] = [];
  let n = 0;

  before(() => {
    sb = makeSandbox();
    process.env.TELEPATHY_HOME = sb.home;
    process.env.CLAUDE_CONFIG_DIR = sb.env.CLAUDE_CONFIG_DIR;
    process.env.CODEX_HOME = sb.codexHome;
  });

  const assertNoRepeatedSentence = (text: string) => {
    const kept: string[] = [];
    for (const part of text.split(/(?<=\.)\s+/)) {
      const sentence = part.trim();
      if (!sentence) continue;
      const body = sentence.replace(/\.+$/, '');
      for (const prev of kept) {
        const prevBody = prev.replace(/\.+$/, '');
        assert.equal(prevBody === body || prevBody.startsWith(body) || body.startsWith(prevBody), false, text);
      }
      kept.push(sentence);
    }
  };

  after(async () => {
    endToolCall();
    process.env.TELEPATHY_CONFIRM_WAIT = '0';
    delete process.env.TELEPATHY_CONFIRM_ABORT_MS;
    delete process.env.TELEPATHY_CONFIRM_GRACE_MS;
    delete process.env.TELEPATHY_CONFIRM_POLL_MS;
    delete process.env.TELEPATHY_TRANSCRIPT_DIR;
    await Promise.all(agents.map((agent) => killAndWait(agent)));
    sb.cleanup();
  });

  const arm = (abort: string, grace: string) => {
    process.env.TELEPATHY_CONFIRM_WAIT = '1';
    process.env.TELEPATHY_CONFIRM_ABORT_MS = abort;
    process.env.TELEPATHY_CONFIRM_GRACE_MS = grace;
    process.env.TELEPATHY_CONFIRM_POLL_MS = '20';
    const dir = path.join(sb.home, `tx-${n}`);
    fs.mkdirSync(dir, { recursive: true });
    process.env.TELEPATHY_TRANSCRIPT_DIR = dir;
    return dir;
  };

  const pair = () => {
    const fromProc = fakeAgent();
    const toProc = fakeAgent();
    agents.push(fromProc, toProc);
    const key = `g${n++}`;
    registerPresence('codex', fromProc.pid, { cwd: '/w/from' }, 'codex-thread-tx');
    registerSession('codex', fromProc.pid, { sessionId: 'thread-tx', cwd: '/w/from', source: 'hook', codexHome: sb.codexHome });
    registerPresence('qwen', toProc.pid, { cwd: '/w/docs' }, `qwen-${key}`);
    registerSession('qwen', toProc.pid, { sessionId: key, cwd: '/w/docs', source: 'hook' });
    const from = readPeer('codex-thread-tx');
    const to = readPeer(`qwen-${key}`);
    assert.ok(from && to);
    return { from, to };
  };

  test('a Claude session that moved out of the folder it started in is confirmed from its transcript', () => {
    const proc = fakeAgent();
    agents.push(proc);
    const projects = path.join(sb.env.CLAUDE_CONFIG_DIR, 'projects');
    for (let i = 0; i < 100; i++) fs.mkdirSync(path.join(projects, `-a-other-${String(i).padStart(3, '0')}`), { recursive: true });
    const started = path.join(projects, '-z-started-here');
    fs.mkdirSync(started, { recursive: true });
    registerPresence('claude', proc.pid, { cwd: '/z/started/here' }, 'claude-moved');
    registerSession('claude', proc.pid, { sessionId: 'moved', cwd: '/z/started/here/sub', source: 'hook' });
    const peer = readPeer('claude-moved');
    assert.ok(peer);
    const marker = messageMarker('m-00000000c-abcdef');
    fs.writeFileSync(path.join(started, 'moved.jsonl'), JSON.stringify({ type: 'user', text: marker }) + '\n');
    assert.equal(transcriptHasMarker(peer, marker), true);
  });

  test('the default wait is 100s plus 10s, under Claude\'s background move', () => {
    delete process.env.TELEPATHY_CONFIRM_ABORT_MS;
    delete process.env.TELEPATHY_CONFIRM_GRACE_MS;
    assert.equal(confirmAbortMs(), 100_000);
    assert.equal(confirmGraceMs(), 10_000);
    assert.equal(confirmAbortMs() + confirmGraceMs(), 110_000);
    assert.ok(confirmAbortMs() + confirmGraceMs() < 120_000);
  });

  test('the 110s window is measured from the tool call, including time already spent', () => {
    process.env.TELEPATHY_CONFIRM_ABORT_MS = '100000';
    process.env.TELEPATHY_CONFIRM_GRACE_MS = '10000';
    beginToolCall(1_000_000);
    try {
      assert.deepEqual(confirmWindow(1_000_000), { abort: 100_000, grace: 10_000, deadline: 1_110_000 });
      assert.deepEqual(confirmWindow(1_016_000), { abort: 84_000, grace: 10_000, deadline: 1_110_000 });
      assert.deepEqual(confirmWindow(1_105_000), { abort: 0, grace: 5_000, deadline: 1_110_000 });
      assert.deepEqual(confirmWindow(1_200_000), { abort: 0, grace: 0, deadline: 1_110_000 });
    } finally {
      endToolCall();
      delete process.env.TELEPATHY_CONFIRM_ABORT_MS;
      delete process.env.TELEPATHY_CONFIRM_GRACE_MS;
    }
  });

  test('a tool call that already used most of the window does not wait out the rest of the abort', async () => {
    arm('30000', '5000');
    beginToolCall(Date.now() - 34_000);
    const { from, to } = pair();
    const started = Date.now();
    try {
      const result = await sendMessage(from, to.id, 'almost out of time');
      // About 1s of grace is left. Waiting out a fresh 30s abort would miss this.
      assert.ok(Date.now() - started < 15_000, `confirm took ${Date.now() - started}ms`);
      assert.equal(result.ok, false);
      if (result.ok) return;
      assertNoRepeatedSentence(result.error);
      assert.equal(fs.existsSync(inboxDir(to.id)) ? fs.readdirSync(inboxDir(to.id)).length : 0, 0);
    } finally {
      endToolCall();
    }
  });

  test('success is the marker in the transcript', async () => {
    const dir = arm('2000', '200');
    const { from, to } = pair();
    const pending = sendMessage(from, to.id, 'hello confirm');
    const file = await waitFor(() => {
      try {
        return fs.readdirSync(inboxDir(to.id))[0];
      } catch {
        return undefined;
      }
    });
    const msg = JSON.parse(fs.readFileSync(path.join(inboxDir(to.id), file), 'utf8')) as { id: string };
    fs.writeFileSync(path.join(dir, 'session.jsonl'), `${messageMarker(msg.id)}\n`);
    const result = await pending;
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.match(result.status, new RegExp(`The transcript shows ${messageMarker(msg.id)}`));
  });

  test('an Antigravity brain transcript counts when the extra dir is an unexpanded placeholder', async () => {
    process.env.TELEPATHY_CONFIRM_WAIT = '1';
    process.env.TELEPATHY_CONFIRM_ABORT_MS = '2000';
    process.env.TELEPATHY_CONFIRM_GRACE_MS = '200';
    process.env.TELEPATHY_CONFIRM_POLL_MS = '20';
    const home = path.join(sb.home, 'agy-home');
    fs.mkdirSync(home, { recursive: true });
    const prevHome = process.env.HOME;
    process.env.HOME = home;
    process.env.TELEPATHY_TRANSCRIPT_DIR = '${TELEPATHY_TRANSCRIPT_DIR}';
    const fromProc = fakeAgent();
    const toProc = fakeAgent();
    agents.push(fromProc, toProc);
    const key = `agy${n++}`;
    registerPresence('codex', fromProc.pid, { cwd: '/w/from' }, 'codex-thread-tx');
    registerSession('codex', fromProc.pid, { sessionId: 'thread-tx', cwd: '/w/from', source: 'hook', codexHome: sb.codexHome });
    registerSession('antigravity', toProc.pid, { sessionId: key, cwd: '/w/app', source: 'hook' });
    const from = readPeer('codex-thread-tx');
    const to = readPeer(`antigravity-${key}`);
    assert.ok(from && to);
    try {
      const pending = sendMessage(from, to.id, 'agy confirm');
      const file = await waitFor(() => {
        try {
          return fs.readdirSync(inboxDir(to.id))[0];
        } catch {
          return undefined;
        }
      });
      const msg = JSON.parse(fs.readFileSync(path.join(inboxDir(to.id), file), 'utf8')) as { id: string };
      const transcript = path.join(home, '.gemini', 'antigravity-ide', 'brain', key, '.system_generated', 'logs', 'transcript.jsonl');
      fs.mkdirSync(path.dirname(transcript), { recursive: true });
      fs.writeFileSync(transcript, `${messageMarker(msg.id)}\n`);
      const result = await pending;
      assert.equal(result.ok, true, result.ok ? '' : result.error);
    } finally {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
      delete process.env.TELEPATHY_TRANSCRIPT_DIR;
    }
  });

  test('a timeout withdraws the inbox and is not success', async () => {
    arm('200', '80');
    const { from, to } = pair();
    const result = await sendMessage(from, to.id, 'never confirmed');
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.error, /^Message failed:/);
    assert.match(result.error, /unconfirmed/);
    assertNoRepeatedSentence(result.error);
    assert.equal(fs.existsSync(inboxDir(to.id)) && fs.readdirSync(inboxDir(to.id)).length > 0, false);
    assert.equal(fs.readdirSync(withdrawnDir(to.id)).length, 1);
  });

  test('a marker during the grace period is still success', async () => {
    const dir = arm('180', '8000');
    const { from, to } = pair();
    const pending = sendMessage(from, to.id, 'late but delivered');
    const name = await waitFor(() => {
      try {
        return fs.readdirSync(withdrawnDir(to.id))[0];
      } catch {
        return undefined;
      }
    });
    const msg = JSON.parse(fs.readFileSync(path.join(withdrawnDir(to.id), name), 'utf8')) as { id: string };
    fs.writeFileSync(path.join(dir, 'late.jsonl'), `${messageMarker(msg.id)}\n`);
    const result = await pending;
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.match(result.status, /The transcript shows telepathy-id:/);
    assert.equal(fs.existsSync(path.join(withdrawnDir(to.id), name)), false);
    assert.equal(fs.existsSync(path.join(archiveDir(to.id), name)), true);
  });

  test('a claim without the marker is not success', async () => {
    arm('500', '150');
    const { from, to } = pair();
    const pending = sendMessage(from, to.id, 'claimed only');
    const file = await waitFor(() => {
      try {
        return fs.readdirSync(inboxDir(to.id))[0];
      } catch {
        return undefined;
      }
    });
    const archive = path.join(sb.home, 'peers', to.id, 'archive');
    fs.mkdirSync(archive, { recursive: true });
    fs.renameSync(path.join(inboxDir(to.id), file), path.join(archive, file));
    const result = await pending;
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.error, /^Message failed:/);
    assert.match(result.error, /withdrawn/);
    assert.doesNotMatch(result.error, /already claimed/);
    assert.equal(fs.existsSync(path.join(archive, file)), false);
    assert.equal(fs.existsSync(path.join(withdrawnDir(to.id), file)), true);
    assert.equal(claimInbox(to.id).length, 0);
    assert.equal(fs.existsSync(path.join(inboxDir(to.id), file)), false);
    assertNoRepeatedSentence(result.error);
  });

  test('an expired message and a withdrawn marker are not claimed again', () => {
    const { to } = pair();
    const expired: Message = {
      id: `m-expired00-${n.toString(16).padStart(6, '0')}`,
      from: { id: 'codex-1', agent: 'codex', name: 'from', address: 'codex:from' },
      to: { id: to.id, agent: to.agent, name: to.name, address: to.address },
      body: 'too late',
      sentAt: new Date().toISOString(),
      deliverBy: Date.now() - 1,
    };
    writeToInbox(expired);
    assert.equal(claimInbox(to.id).length, 0);
    assert.equal(fs.existsSync(path.join(withdrawnDir(to.id), `${expired.id}.json`)), true);
    assert.equal(fs.existsSync(path.join(inboxDir(to.id), `${expired.id}.json`)), false);
    writeToInbox(expired);
    assert.equal(claimInbox(to.id).length, 0);
    assert.equal(fs.existsSync(path.join(inboxDir(to.id), `${expired.id}.json`)), false);
  });

  test('a session that is not running stores nothing', async () => {
    arm('5000', '5000');
    const fromProc = fakeAgent();
    const toProc = fakeAgent();
    agents.push(fromProc, toProc);
    const key = `closed${n++}`;
    registerPresence('codex', fromProc.pid, { cwd: '/w/from' }, 'codex-thread-closed');
    registerSession('codex', fromProc.pid, { sessionId: 'thread-closed', cwd: '/w/from', source: 'hook', codexHome: sb.codexHome });
    registerPresence('opencode', toProc.pid, { cwd: '/w/ui' }, `opencode-${key}`);
    registerSession('opencode', toProc.pid, { sessionId: key, cwd: '/w/ui', source: 'plugin' });
    const from = readPeer('codex-thread-closed');
    const to = readPeer(`opencode-${key}`);
    assert.ok(from && to);
    await killAndWait(toProc);
    const result = await sendMessage(from, to.address, 'while you are closed');
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.error, /^Message failed:/);
    assert.match(result.error, /is offline \(session not running\)\. Nothing was left in its inbox\./);
    assert.doesNotMatch(result.error, /\b(stays|stored|delivered)\b/i);
    assertNoRepeatedSentence(result.error);
    assert.equal(fs.existsSync(inboxDir(to.id)) ? fs.readdirSync(inboxDir(to.id)).length : 0, 0);
  });

  test('mail written while the session was live is withdrawn when it goes offline during the wait', async () => {
    arm('5000', '5000');
    const fromProc = fakeAgent();
    const toProc = fakeAgent();
    agents.push(fromProc, toProc);
    registerPresence('codex', fromProc.pid, { cwd: '/w/from' }, 'codex-thread-inflight');
    registerSession('codex', fromProc.pid, { sessionId: 'thread-inflight', cwd: '/w/from', source: 'hook', codexHome: sb.codexHome });
    registerPresence('claude', toProc.pid, { cwd: '/w/live' }, 'claude-live');
    registerSession('claude', toProc.pid, { sessionId: 'live', cwd: '/w/live', source: 'hook' });
    const from = readPeer('codex-thread-inflight');
    const to = readPeer('claude-live');
    assert.ok(from && to);
    const pending = sendMessage(from, to.id, 'already handed over');
    const file = await waitFor(() => {
      try {
        return fs.readdirSync(inboxDir(to.id))[0];
      } catch {
        return undefined;
      }
    });
    await killAndWait(toProc);
    const result = await pending;
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.error, /^Message failed:/);
    assert.match(result.error, /The inbox copy was withdrawn/);
    assert.doesNotMatch(result.error, /The inbox copy was withdrawn\. The inbox copy was withdrawn/);
    assert.equal(result.error.split('The inbox copy was withdrawn').length - 1, 1);
    assertNoRepeatedSentence(result.error);
    assert.doesNotMatch(result.error, /\b(stays|stored|delivered)\b/i);
    assert.equal(fs.existsSync(path.join(inboxDir(to.id), file)), false);
    assert.equal(fs.existsSync(path.join(withdrawnDir(to.id), file)), true);
  });

  test('a held socket result is not a clean failure, and an interrupt withdraw does not say the inbox stays', async () => {
    arm('120', '40');
    const { from, to } = pair();
    const held = await confirmDelivery(
      to,
      { id: 'm-000000002-aabbcc', from: from, to, body: 'held copy', sentAt: new Date().toISOString() },
      'Message not confirmed for gemini:x. Claude reported the inbox-socket post as held. That copy cannot be recalled and may still be delivered if the hold is released. The inbox copy was withdrawn so a later turn does not also show it.',
    );
    assert.equal(held.confirmed, false);
    assert.match(held.status, /cannot be recalled/);
    assert.doesNotMatch(held.status, /^Message failed:/);
    assertNoRepeatedSentence(held.status);

    const interruptedMessage = {
      id: 'm-000000003-bbccdd',
      from,
      to,
      body: 'interrupted',
      sentAt: new Date().toISOString(),
    };
    fs.mkdirSync(inboxDir(to.id), { recursive: true });
    fs.writeFileSync(path.join(inboxDir(to.id), `${interruptedMessage.id}.json`), JSON.stringify(interruptedMessage));
    const interrupted = await confirmDelivery(
      to,
      { id: 'm-000000003-bbccdd', from: from, to, body: 'interrupted', sentAt: new Date().toISOString() },
      'Message stored for gemini:x. Codex was interrupted, so its queue will not deliver this. It stays in the inbox for the next prompt, or until the session calls read_messages.',
    );
    assert.equal(interrupted.confirmed, false);
    assert.match(interrupted.status, /^Message failed:/);
    assert.match(interrupted.status, /The inbox copy was withdrawn, so the next prompt will not see it/);
    assert.doesNotMatch(interrupted.status, /It stays in the inbox/);
    assert.doesNotMatch(interrupted.status, /\b(stays|stored|delivered)\b/i);
    assertNoRepeatedSentence(interrupted.status);
  });

  test('a hold that posts nothing fails by saying the receiver is holding, not that it has no listener', async () => {
    arm('80', '40');
    const fromProc = fakeAgent();
    const toProc = fakeAgent();
    agents.push(fromProc, toProc);
    registerPresence('codex', fromProc.pid, { cwd: '/w/from' }, 'codex-thread-hold');
    registerSession('codex', fromProc.pid, { sessionId: 'thread-hold', cwd: '/w/from', source: 'hook', codexHome: sb.codexHome });
    registerPresence('claude', toProc.pid, { cwd: '/w/held' }, 'claude-held');
    registerSession('claude', toProc.pid, { sessionId: 'held', cwd: '/w/held', source: 'hook' });
    fs.mkdirSync(sb.env.CLAUDE_CONFIG_DIR, { recursive: true });
    const settings = path.join(sb.env.CLAUDE_CONFIG_DIR, 'settings.json');
    fs.writeFileSync(settings, JSON.stringify({ crossSessionInbound: 'hold' }));
    const from = readPeer('codex-thread-hold');
    const to = readPeer('claude-held');
    assert.ok(from && to);
    const result = await sendMessage(from, to.id, 'while you hold');
    fs.rmSync(settings, { force: true });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.error, /Nothing was posted to .+: that session is holding peer messages \(crossSessionInbound is hold\)\. The inbox copy was withdrawn\./);
    assert.doesNotMatch(result.error, /Message stored/);
    assert.doesNotMatch(result.error, /\bdelivered\b/i);
    assert.doesNotMatch(result.error, /no listener/);
    assert.doesNotMatch(result.error, /It has no listener/);
    assertNoRepeatedSentence(result.error);
  });

  test('a failed confirm does not call an unconfirmed handoff delivered', async () => {
    arm('40', '20');
    const { from, to } = pair();
    const result = await confirmDelivery(
      to,
      { id: 'm-000000004-ccddee', from, to, body: 'listener only', sentAt: new Date().toISOString() },
      'Message delivered to opencode:app [opencode-ses_x].',
    );
    assert.equal(result.confirmed, false);
    assert.match(result.status, /Strongest signal: Unconfirmed handoff to opencode:app \[opencode-ses_x\]\./);
    assert.doesNotMatch(result.status, /\bdelivered\b/i);
    assertNoRepeatedSentence(result.status);
  });

  test('a failed confirm deletes a queued Codex item and withdraws the inbox', async () => {
    arm('60', '30');
    process.env.TELEPATHY_CODEX_BIN = sb.env.TELEPATHY_CODEX_BIN;
    process.env.FAKE_CODEX_LOG = sb.env.FAKE_CODEX_LOG;
    const fromProc = fakeAgent();
    const toProc = fakeAgent();
    agents.push(fromProc, toProc);
    registerPresence('claude', fromProc.pid, { cwd: '/w/from' }, 'claude-qfrom');
    registerSession('claude', fromProc.pid, { sessionId: 'qfrom', cwd: '/w/from', source: 'hook' });
    registerPresence('codex', toProc.pid, { cwd: '/w/q', codexHome: sb.codexHome }, 'codex-thread-qdel');
    registerSession('codex', toProc.pid, { sessionId: 'thread-qdel', cwd: '/w/q', source: 'hook', codexHome: sb.codexHome });
    const from = readPeer('claude-qfrom');
    const to = readPeer('codex-thread-qdel');
    assert.ok(from && to);
    const message = {
      id: 'm-000000005-qdel',
      from,
      to,
      body: 'queued',
      sentAt: new Date().toISOString(),
      codexQueueId: 'q-live',
      codexThreadId: 'thread-qdel',
    };
    fs.mkdirSync(inboxDir(to.id), { recursive: true });
    fs.writeFileSync(path.join(inboxDir(to.id), `${message.id}.json`), JSON.stringify(message));
    fs.writeFileSync(`${sb.codexLog}.queue.json`, JSON.stringify(['q-live']));
    const before = fs.existsSync(sb.codexLog) ? fs.readFileSync(sb.codexLog, 'utf8') : '';
    const result = await confirmDelivery(to, message, 'Message queued for delivery to codex:q.');
    assert.equal(result.confirmed, false);
    assert.match(result.status, /^Message failed:/);
    assert.match(result.status, /The Codex queue item was removed/);
    assert.doesNotMatch(result.status, /\b(stays|stored|delivered)\b/i);
    assertNoRepeatedSentence(result.status);
    assert.equal(fs.existsSync(path.join(inboxDir(to.id), `${message.id}.json`)), false);
    assert.equal(fs.existsSync(path.join(withdrawnDir(to.id), `${message.id}.json`)), true);
    assert.match(fs.readFileSync(sb.codexLog, 'utf8').slice(before.length), /app-server/);
    assert.deepEqual(JSON.parse(fs.readFileSync(`${sb.codexLog}.queue.json`, 'utf8')), []);
  });

  test('copilot confirm reads the recorded COPILOT_HOME log and a pump transcript without hosted.json', () => {
    const savedHome = process.env.HOME;
    const savedCopilot = process.env.COPILOT_HOME;
    const savedTranscript = process.env.TELEPATHY_TRANSCRIPT_DIR;
    delete process.env.COPILOT_HOME;
    delete process.env.TELEPATHY_TRANSCRIPT_DIR;
    const home = path.join(sb.home, 'empty-home');
    fs.mkdirSync(home, { recursive: true });
    process.env.HOME = home;
    const proc = fakeAgent();
    agents.push(proc);
    const sessionId = 'sess-copilot';
    const id = 'copilot-sess-copilot';
    const copilotHome = path.join(sb.home, 'copilot-home');
    const recorded = path.join(copilotHome, 'session-state', sessionId, 'events.jsonl');
    try {
      registerPresence('copilot', proc.pid, { cwd: '/work' }, id);
      registerSession('copilot', proc.pid, { sessionId, cwd: '/work', source: 'hook', transcriptPath: recorded });
      const peer = readPeer(id);
      assert.ok(peer);
      const inHome = messageMarker('m-000000009-abc123');
      assert.equal(transcriptHasMarker(peer, inHome), false);
      fs.mkdirSync(path.dirname(recorded), { recursive: true });
      fs.writeFileSync(recorded, JSON.stringify({ type: 'session.start', data: { initialPrompt: inHome } }) + '\n');
      assert.equal(transcriptHasMarker(peer, inHome), false);
      fs.appendFileSync(recorded, JSON.stringify({ type: 'user.message', data: { content: inHome } }) + '\n');
      assert.equal(transcriptHasMarker(peer, inHome), true);
      const peerDir = path.join(sb.home, 'peers', id);
      assert.equal(fs.existsSync(path.join(peerDir, 'hosted.json')), false);

      const pumped = messageMarker('m-00000000a-def456');
      assert.equal(transcriptHasMarker(peer, pumped), false);
      fs.appendFileSync(path.join(peerDir, 'delivery-transcript.jsonl'), `${pumped}\n`);
      assert.equal(transcriptHasMarker(peer, pumped), true);

      const unrecorded = fakeAgent();
      agents.push(unrecorded);
      registerPresence('copilot', unrecorded.pid, { cwd: '/work' }, 'copilot-sess-plain');
      registerSession('copilot', unrecorded.pid, { sessionId: 'sess-plain', cwd: '/work', source: 'hook' });
      const plain = readPeer('copilot-sess-plain');
      assert.ok(plain);
      const onlyCustom = messageMarker('m-00000000b-aabbcc');
      const customOnly = path.join(copilotHome, 'session-state', 'sess-plain', 'events.jsonl');
      fs.mkdirSync(path.dirname(customOnly), { recursive: true });
      fs.writeFileSync(customOnly, `${onlyCustom}\n`);
      assert.equal(transcriptHasMarker(plain, onlyCustom), false);
      const fallback = path.join(home, '.copilot', 'session-state', 'sess-plain', 'events.jsonl');
      fs.mkdirSync(path.dirname(fallback), { recursive: true });
      fs.writeFileSync(
        fallback,
        JSON.stringify({ type: 'hook.start', data: { hookType: 'userPromptSubmitted', prompt: onlyCustom } }) + '\n',
      );
      assert.equal(transcriptHasMarker(plain, onlyCustom), true);
    } finally {
      if (savedHome === undefined) delete process.env.HOME;
      else process.env.HOME = savedHome;
      if (savedCopilot === undefined) delete process.env.COPILOT_HOME;
      else process.env.COPILOT_HOME = savedCopilot;
      if (savedTranscript === undefined) delete process.env.TELEPATHY_TRANSCRIPT_DIR;
      else process.env.TELEPATHY_TRANSCRIPT_DIR = savedTranscript;
    }
  });
});
