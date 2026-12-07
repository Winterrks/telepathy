import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { type AcpSession, startAcpSession } from '../src/acp/host.ts';
import { makeSandbox, ROOT, type Sandbox, waitFor } from './helpers.ts';

const FAKE = path.join(ROOT, 'test', 'fixtures', 'fake-harness.mjs');

describe('a message to a Codex agent in the middle of a turn', () => {
  let sb: Sandbox;
  let bin: string;
  let log: string;

  before(() => {
    sb = makeSandbox();
    bin = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-steer-bins-'));
    log = path.join(bin, 'harness.jsonl');
    const file = path.join(bin, 'codex-acp');
    fs.writeFileSync(file, `#!/usr/bin/env node\nprocess.env.FAKE_ARGV0 = 'codex-acp';\nimport(process.env.FAKE_HARNESS_FILE);\n`);
    fs.chmodSync(file, 0o755);
  });

  after(() => {
    sb.cleanup();
    fs.rmSync(bin, { recursive: true, force: true });
  });

  const events = () =>
    fs.existsSync(log)
      ? fs
          .readFileSync(log, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : [];
  const promptsWith = (text: string) =>
    events().filter((e) => e.event === 'acp' && e.method === 'session/prompt' && JSON.stringify(e.params).includes(text));

  const start = (extra: Record<string, string>) => {
    fs.rmSync(log, { force: true });
    return startAcpSession({
      agent: 'codex',
      bin: path.join(bin, 'codex-acp'),
      args: [],
      cwd: ROOT,
      headless: true,
      mcp: false,
      env: {
        ...sb.env,
        FAKE_HARNESS_FILE: FAKE,
        FAKE_HARNESS_LOG: log,
        FAKE_ACP_SESSION_ID: 'thread-steer',
        FAKE_ACP_HOLD_MS: '2500',
        ...extra,
      },
      emit: () => {},
    });
  };

  /** A message from the inbox pump: pending until claimed, with the claim counted. */
  const inboxMessage = (id: string) => {
    let inInbox = true;
    let claims = 0;
    return {
      text: `Please also check the fog. telepathy-id:${id}`,
      stillPending: () => inInbox,
      withdrawn: () => false,
      claim: () => {
        claims += 1;
        const was = inInbox;
        inInbox = false;
        return was;
      },
      claims: () => claims,
    };
  };

  const midTurn = async (session: AcpSession, id: string) => {
    void session.prompt('Work on the sky.');
    await waitFor(() => (session.busy() ? true : undefined), 5000);
    const message = inboxMessage(id);
    const sentAt = Date.now();
    let started = false;
    const ok = await session.prompt(message.text, message.stillPending, message.withdrawn, () => (started = true), message.claim);
    return { ok, after: Date.now() - sentAt, started, claims: message.claims() };
  };

  test('goes into the running turn and counts once Codex has it, without waiting for the turn to end', async () => {
    const session = await start({ FAKE_ACP_STEERING: '1' });
    try {
      const got = await midTurn(session, 'm-0steer01-abc123');
      assert.equal(got.ok, true);
      assert.ok(got.after < 1500, `delivered after ${got.after}ms, inside the 2.5s turn`);
      assert.equal(got.started, true);
      assert.equal(got.claims, 1);
      const steers = events().filter((e) => e.event === 'steer');
      assert.equal(steers.length, 1);
      assert.equal(steers[0].running, true);
      assert.equal(steers[0].idle, 'promptRequired');
      await waitFor(() => (session.busy() ? undefined : true), 5000);
      assert.equal(promptsWith('m-0steer01-abc123').length, 0);
    } finally {
      session.close();
    }
  });

  test('that Codex dropped goes as the next prompt, once', async () => {
    const session = await start({ FAKE_ACP_STEERING: '1', FAKE_ACP_STEER_DROP: '1' });
    try {
      const got = await midTurn(session, 'm-0steer02-abc123');
      assert.equal(got.ok, true);
      assert.ok(got.after >= 1500, `waited for the turn: ${got.after}ms`);
      assert.equal(got.claims, 1);
      assert.equal(events().filter((e) => e.event === 'steer').length, 1);
      assert.equal(promptsWith('m-0steer02-abc123').length, 1);
    } finally {
      session.close();
    }
  });

  test('to an adapter without steering waits for the turn to end, as before', async () => {
    const session = await start({});
    try {
      const got = await midTurn(session, 'm-0steer03-abc123');
      assert.equal(got.ok, true);
      assert.ok(got.after >= 1500, `waited for the turn: ${got.after}ms`);
      assert.equal(events().filter((e) => e.event === 'steer').length, 0);
      assert.equal(promptsWith('m-0steer03-abc123').length, 1);
    } finally {
      session.close();
    }
  });
});
