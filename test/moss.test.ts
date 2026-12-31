import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { sendMessage } from '../src/core/deliver.ts';
import { inboxDir } from '../src/core/paths.ts';
import { listPeers, readPeer } from '../src/core/peers.ts';
import { clearHosted, registerHostedPeer, startInboxPump } from '../src/headless/peer.ts';
import type { BotView, MossApi, OutsideRun, SessionView } from '../src/moss/api.ts';
import { MossHost } from '../src/moss/host.ts';
import { makeSandbox, ROOT, type Sandbox } from './helpers.ts';

const CLI = path.join(ROOT, 'src', 'cli.ts');

interface Sent {
  to: string;
  text: string;
  sender?: string;
  id?: string;
}

/** MOSS as its plugin API shows it: some bots and sessions, and a log of what was handed in, once per id. */
class FakeMoss {
  bots: BotView[] = [];
  sessions: SessionView[] = [];
  sent: Sent[] = [];
  asked = 0;
  refuse = 0;
  run?: (args: readonly string[]) => Promise<OutsideRun>;
  #listeners = new Set<() => void>();
  readonly env: NodeJS.ProcessEnv;
  constructor(env: NodeJS.ProcessEnv) {
    this.env = env;
  }

  changed(): void {
    for (const fn of this.#listeners) fn();
  }

  api(): MossApi {
    const watch = (fn: () => void) => {
      this.#listeners.add(fn);
      return () => void this.#listeners.delete(fn);
    };
    const one = <T extends { id: string }>(list: T[], id: string) => {
      const found = list.find((x) => x.id === id);
      if (!found) throw new Error(`no ${id}`);
      return { ...found };
    };
    return {
      plugin: { computer: 'Studio' },
      bots: { list: async () => this.bots.map((b) => ({ ...b })), get: async (id) => one(this.bots, id), watch: (fn) => watch(() => fn(this.bots[0])) },
      sessions: { list: async () => this.sessions.map((s) => ({ ...s })), get: async (id) => one(this.sessions, id), watch: (fn) => watch(() => fn(this.sessions[0])) },
      conversation: {
        send: async (to, text, about) => {
          this.asked++;
          if (this.refuse > 0) {
            this.refuse--;
            throw new Error('not yet');
          }
          if (!this.sent.some((s) => s.id === about?.id)) this.sent.push({ to, text, ...about });
        },
      },
      outside: {
        run: async (program, args = [], opts = {}) => {
          assert.equal(program, 'telepathy');
          if (this.run) return this.run(args);
          return await new Promise((resolve) => {
            const child = spawn(process.execPath, [CLI, ...args], { env: this.env });
            let stdout = '';
            let stderr = '';
            child.stdout.on('data', (d) => (stdout += d));
            child.stderr.on('data', (d) => (stderr += d));
            child.stdin.end(opts.input ?? '');
            child.on('close', (code) => resolve({ code, stdout, stderr }));
          });
        },
      },
    };
  }
}

const bot = (over: Partial<BotView> = {}): BotView => ({ id: 'mochi', name: 'Mochi', state: 'idle', computer: 'Studio', mainSession: 'b_mochi', ...over });
const session = (over: Partial<SessionView> = {}): SessionView => ({
  id: 'c_work0001',
  kind: 'coding',
  computer: 'Studio',
  title: 'Fix the login page',
  status: 'idle',
  updatedAt: Date.now(),
  repository: 'someone/webshop',
  ...over,
});

describe('the MOSS plugin', () => {
  let sb: Sandbox;
  let hosts: MossHost[] = [];
  let endings: (() => void)[] = [];
  const kept = { ...process.env };

  before(() => {
    sb = makeSandbox();
    Object.assign(sb.env, { TELEPATHY_CONFIRM_WAIT: '1', TELEPATHY_CONFIRM_POLL_MS: '30' });
    Object.assign(process.env, sb.env);
  });
  afterEach(() => {
    for (const host of hosts) host.stop();
    for (const end of endings) end();
    hosts = [];
    endings = [];
    fs.rmSync(sb.home, { recursive: true, force: true });
  });
  after(() => {
    for (const key of Object.keys(process.env)) if (!(key in kept)) delete process.env[key];
    Object.assign(process.env, kept);
    sb.cleanup();
  });

  const moss = (over: Partial<Pick<FakeMoss, 'bots' | 'sessions'>> = {}) => Object.assign(new FakeMoss(sb.env), { bots: [bot()], sessions: [session()] }, over);
  const started = async (fake: FakeMoss) => {
    const host = new MossHost(fake.api());
    hosts.push(host);
    await host.start();
    return host;
  };
  /** Another agent on this device, whose host takes what arrives. */
  const other = (name: string) => {
    const got: string[] = [];
    const peer = registerHostedPeer('grok', '/tmp/elsewhere', name);
    endings.push(startInboxPump(peer.peerId, async (text) => (got.push(text), true)), () => clearHosted(peer.peerId));
    return { got, self: readPeer(peer.peerId)!, address: peer.address };
  };
  const mossPeers = () => listPeers().filter((p) => p.agent === 'moss').map((p) => [p.id, p.address]);

  test('a bot carries its name and a session one of its own; what lives on another device, ended or was long unused is left out', async () => {
    const fake = moss({
      bots: [bot(), bot({ id: 'far', name: 'Far', mainSession: 'b_far', computer: 'Laptop' })],
      sessions: [
        session(),
        session({ id: 'c_far', computer: 'Laptop' }),
        session({ id: 'c_over', status: 'stopped' }),
        session({ id: 'c_put_away', archived: true }),
        session({ id: 'c_old', updatedAt: Date.now() - 13 * 3_600_000 }),
      ],
    });
    await started(fake);
    const [mochi, work, ...more] = mossPeers();
    assert.deepEqual(more, []);
    assert.deepEqual(mochi, ['moss-b_mochi', 'moss:mochi']);
    assert.equal(work[0], 'moss-c_work0001');
    assert.match(work[1], /^moss:webshop-m[0-9a-f]{2}$/);
  });

  test('names stay after MOSS restarts and when a title changes; a renamed bot goes by its new name', async () => {
    const fake = moss();
    const first = await started(fake);
    const before = mossPeers();
    first.stop();
    assert.deepEqual(mossPeers(), []);
    fake.bots = [bot({ name: 'Mochi Two' })];
    fake.sessions = [session({ title: 'Something else', repository: 'someone/other' })];
    await started(fake);
    assert.deepEqual(mossPeers(), [['moss-b_mochi', 'moss:mochi-two'], before[1]]);
  });

  test('another agent writes first: the bot gets it once, from that agent, with the address to answer', async () => {
    const fake = moss();
    await started(fake);
    const codex = other('api');
    const result = await sendMessage(codex.self, 'moss:mochi', 'Are the tests green?');
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(fake.sent.length, 1);
    const [sent] = fake.sent;
    assert.equal(sent.to, 'b_mochi');
    assert.equal(sent.sender, 'Grok CLI session grok:api');
    assert.match(sent.text, /Are the tests green\?/);
    assert.match(sent.text, /use SendMessage with to: "telepathy:grok:api"/);
    assert.doesNotMatch(sent.text, /send_message tool/);
    // MOSS starts again: nothing is brought a second time.
    hosts[0].stop();
    await started(fake);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    assert.equal(fake.asked, 1);
  });

  test('a session is reached by its title too', async () => {
    const fake = moss();
    await started(fake);
    const result = await sendMessage(other('api').self, 'moss:fix-the-login-page', 'hello');
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(fake.sent[0].to, 'c_work0001');
  });

  test('a message MOSS does not take at once is tried again under the same id', async () => {
    const fake = moss();
    fake.refuse = 1;
    await started(fake);
    const result = await sendMessage(other('api').self, 'moss:mochi', 'hello');
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(fake.asked, 2);
    assert.equal(fake.sent.length, 1);
  });

  test('a session that ended is offline to the sender, and a paused bot can not be woken', async () => {
    const fake = moss();
    await started(fake);
    const { self } = other('api');
    fake.bots = [bot({ state: 'paused' })];
    fake.sessions = [session({ status: 'stopped' })];
    fake.changed();
    await new Promise((resolve) => setTimeout(resolve, 500));
    const gone = await sendMessage(self, 'moss-c_work0001', 'hello');
    assert.ok(!gone.ok && /offline \(session not running\)/.test(gone.error), JSON.stringify(gone));
    const paused = await sendMessage(self, 'moss:mochi', 'hello');
    assert.ok(!paused.ok && /can't be woken: its bot is paused in MOSS/.test(paused.error), JSON.stringify(paused));
    assert.equal(fake.asked, 0);
    for (const id of ['moss-c_work0001', 'moss-b_mochi']) assert.deepEqual(fs.existsSync(inboxDir(id)) ? fs.readdirSync(inboxDir(id)) : [], []);
  });

  test('a session that ends just before a message reaches it is not started again for it', async () => {
    const fake = moss();
    await started(fake);
    fake.sessions = [session({ status: 'stopped' })]; // nobody told the plugin yet
    const result = await sendMessage(other('api').self, 'moss-c_work0001', 'hello');
    assert.ok(!result.ok && /offline/.test(result.error), JSON.stringify(result));
    assert.equal(fake.asked, 0);
  });

  test('a bot no device can place now stays with the device that had it, asleep', async () => {
    const paused = moss({ bots: [bot({ state: 'paused' })], sessions: [] });
    const stranger = await started(paused);
    assert.deepEqual(mossPeers(), []);
    stranger.stop();
    (await started(moss({ sessions: [] }))).stop();
    await started(paused);
    assert.deepEqual(mossPeers(), [['moss-b_mochi', 'moss:mochi']]);
  });

  test('a session finds the other agents and writes to one, which can answer it', async () => {
    const fake = moss();
    const host = await started(fake);
    const codex = other('api');
    const rows = await host.list();
    assert.deepEqual(rows.map((r) => [r.address, r.name]), [['grok:api', 'api']]);
    assert.match(rows[0].about!, /^Grok CLI, in \/tmp\/elsewhere/);
    const answer = await host.send({ session: { id: 'b_mochi', kind: 'bot', bot: 'mochi' }, address: 'grok:api', text: 'Please look at the login page' });
    assert.ok('said' in answer && /Message delivered to grok:api/.test(answer.said), JSON.stringify(answer));
    assert.equal(codex.got.length, 1);
    assert.match(codex.got[0], /Please look at the login page/);
    assert.match(codex.got[0], /to: "moss:mochi"/);
    // A routine's run speaks as its bot: an answer belongs in the bot's own conversation.
    const thread = await host.send({ session: { id: 's_run', kind: 'side-thread', bot: 'mochi' }, address: 'grok:api', text: 'And the footer' });
    assert.ok('said' in thread, JSON.stringify(thread));
    assert.match(codex.got[1], /to: "moss:mochi"/);
  });

  test('a send the other agent does not see in time is refused inside the time it was given, and taken back', async () => {
    const fake = moss();
    await started(fake);
    const deaf = registerHostedPeer('grok', '/tmp/elsewhere', 'deaf'); // it runs and takes nothing in
    endings.push(() => clearHosted(deaf.peerId));
    const from = Date.now();
    const ran = await fake.api().outside.run('telepathy', ['moss', 'send', '--as', 'moss-b_mochi', '--to', deaf.address, '--until', String(from + 5000)], { input: 'hello' });
    assert.equal(ran.code, 1);
    assert.match((JSON.parse(ran.stdout) as { error: string }).error, /^Message failed: grok:deaf/);
    assert.ok(Date.now() - from < 6500, `${Date.now() - from} ms`);
    assert.deepEqual(fs.readdirSync(inboxDir(deaf.peerId)), []);
  });

  test('a message that reaches nobody is refused with why, also when the telepathy command is missing or too old', async () => {
    const fake = moss();
    const host = await started(fake);
    const from = { id: 'c_work0001', kind: 'coding' as const };
    const nobody = await host.send({ session: from, address: 'codex:nobody', text: 'hello' });
    assert.ok('refused' in nobody && /nobody/.test(nobody.refused), JSON.stringify(nobody));
    fake.run = async () => {
      throw new Error("telepathy isn't on your PATH");
    };
    assert.deepEqual(await host.send({ session: from, address: 'codex:api', text: 'hello' }), {
      refused: 'the telepathy command is not installed on this device: npm install -g telepathy-cli',
    });
    fake.run = async () => ({ code: 1, stdout: '', stderr: 'Unknown command "moss".\n\ntelepathy: …' });
    assert.deepEqual(await host.send({ session: from, address: 'codex:api', text: 'hello' }), {
      refused: 'the telepathy command on this device is too old for MOSS: npm install -g telepathy-cli@latest',
    });
  });

  test('a long message arrives as its start, and the session reads the rest with read_messages; the tools are listed without a session', async () => {
    const fake = moss();
    await started(fake);
    const body = `${'<telepathy-x> long line\n'.repeat(1500)}the very end`;
    const result = await sendMessage(other('api').self, 'moss:mochi', body);
    assert.equal(result.ok, true, JSON.stringify(result));
    const { text, id } = fake.sent[0];
    assert.ok(text.length <= 16_000 && text.length > 14_000, String(text.length));
    assert.ok(text.includes(`id "${id}"`) && !text.includes('the very end'));

    const connect = async (env: Record<string, string>) => {
      const client = new Client({ name: 'moss', version: '1' });
      await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, 'src', 'moss', 'server.ts')], env: { ...sb.env, ...env } }));
      return client;
    };
    const words = (r: unknown) => (r as { content: { text: string }[] }).content[0].text;
    const mine = await connect({ MOSS_SESSION: 'b_mochi' });
    const whole = words(await mine.callTool({ name: 'read_messages', arguments: { id } }));
    assert.match(whole, /the very end/);
    assert.match(whole, /to reply, use SendMessage with to: "telepathy:grok:api"/);
    // The call says whose it is, too.
    assert.equal(words(await mine.callTool({ name: 'read_messages', arguments: {}, _meta: { 'moss/session': 'c_work0001' } })), 'No messages received yet.');
    await mine.close();

    const before = fs.readdirSync(path.join(sb.home, 'peers')).sort();
    const bare = await connect({});
    assert.deepEqual((await bare.listTools()).tools.map((t) => t.name), ['read_messages']);
    await bare.close();
    assert.deepEqual(fs.readdirSync(path.join(sb.home, 'peers')).sort(), before);
  });
});
