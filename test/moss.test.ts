import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { sendMessage } from '../src/core/deliver.ts';
import { inboxDir } from '../src/core/paths.ts';
import { listPeers, readPeer, registerPresence } from '../src/core/peers.ts';
import { mossEngineFile, runsInMoss } from '../src/core/moss.ts';
import { clearProcessListCache } from '../src/core/proc.ts';
import { clearHosted, registerHostedPeer, startInboxPump } from '../src/headless/peer.ts';
import type { MossApi, OutsideRun, SessionName, SessionNews } from '../src/moss/api.ts';
import { MossHost } from '../src/moss/host.ts';
import { makeSandbox, ROOT, type Sandbox } from './helpers.ts';

const CLI = path.join(ROOT, 'src', 'cli.ts');

interface Sent {
  to: string;
  text: string;
  sender?: string;
  id?: string;
}

/** MOSS as its plugin API shows it: its sessions by name, and a log of what was handed in, once per id. */
class FakeMoss {
  sessions: SessionName[] = [];
  sent: Sent[] = [];
  asked = 0;
  /** What `conversation.send` fails with, in order. */
  fails: { code?: string; message: string }[] = [];
  run?: (args: readonly string[]) => Promise<OutsideRun>;
  #listeners = new Set<(news: SessionNews) => void>();
  readonly env: NodeJS.ProcessEnv;
  constructor(env: NodeJS.ProcessEnv) {
    this.env = env;
  }

  /** One session changes, and MOSS says so when it began or ended. */
  set(id: string, to: Partial<SessionName>, event?: SessionNews['event']): void {
    this.sessions = this.sessions.map((s) => (s.id === id ? { ...s, ...to } : s));
    const session = this.sessions.find((s) => s.id === id)!;
    if (event) for (const fn of this.#listeners) fn({ event, session });
  }

  api(): MossApi {
    return {
      sessions: {
        names: async () => this.sessions.map((s) => ({ ...s })),
        watchNames: (fn) => {
          this.#listeners.add(fn);
          return () => void this.#listeners.delete(fn);
        },
      },
      conversation: {
        send: async (to, text, about) => {
          this.asked++;
          const fail = this.fails.shift();
          if (fail) throw Object.assign(new Error(fail.message), { code: fail.code });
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

const bot = (over: Partial<SessionName> = {}): SessionName => ({ id: 'b_mochi', kind: 'bot', name: 'Mochi', state: 'idle', ...over });
const session = (over: Partial<SessionName> = {}): SessionName => ({ id: 'c_work0001', kind: 'coding', name: 'Fix the login page', state: 'working', ...over });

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

  const moss = (sessions = [bot(), session()]) => Object.assign(new FakeMoss(sb.env), { sessions });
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

  test('a bot carries its name and a session one of its own; what ended, was long unused or is a routine run is left out', async () => {
    const fake = moss([bot(), session(), session({ id: 'c_over', state: 'ended' }), session({ id: 'c_old', state: 'idle' }), session({ id: 't_run', kind: 'side-thread' })]);
    await started(fake);
    const [mochi, work, ...more] = mossPeers();
    assert.deepEqual(more, []);
    assert.deepEqual(mochi, ['moss-b_mochi', 'moss:mochi']);
    assert.equal(work[0], 'moss-c_work0001');
    assert.match(work[1], /^moss:fix-the-login-page-m[0-9a-f]{2}$/);
  });

  test('where MOSS says when a session was last used, a resting one is listed by that from the start', async () => {
    const hours = (n: number) => Date.now() - n * 3_600_000;
    await started(moss([session({ id: 'c_lately', name: 'Lately', state: 'idle', usedAt: hours(1) }), session({ id: 'c_long', name: 'Long ago', state: 'idle', usedAt: hours(13) }), session({ id: 'c_unsaid', name: 'Unsaid', state: 'idle' })]));
    assert.deepEqual(mossPeers().map(([id]) => id), ['moss-c_lately']);
  });

  test("a routine's run speaks as its bot from the first time where MOSS says whose it is, and until its bot was heard as itself where it doesn't", async () => {
    const agent = other('api');
    const run = { id: 't_run', kind: 'side-thread' as const, bot: 'mochi' };
    for (const [named, reply] of [['mochi', /to: "moss:mochi"/], [undefined, /to: "moss:morning-news-m[0-9a-f]{2}"/]] as const) {
      const host = await started(moss([bot({ bot: named }), session({ id: 't_run', kind: 'side-thread', name: 'Morning news', bot: named })]));
      const answer = await host.send({ session: run, address: 'grok:api', text: `Hello from ${named ?? 'a run'}` });
      assert.ok('said' in answer, JSON.stringify(answer));
      assert.match(agent.got.at(-1)!, reply);
      host.stop();
    }
  });

  test('names stay after MOSS restarts, when a title changes and while a session rests; a renamed bot goes by its new name', async () => {
    const fake = moss();
    const first = await started(fake);
    const before = mossPeers();
    first.stop();
    assert.deepEqual(mossPeers(), []);
    fake.sessions = [bot({ name: 'Mochi Two' }), session({ name: 'Something else', state: 'idle' })];
    await started(fake);
    assert.deepEqual(mossPeers(), [['moss-b_mochi', 'moss:mochi-two'], before[1]]);
  });

  test('a session that begins is listed at once, and its first title names it; what it was called before still reaches it', async () => {
    const fake = moss([bot()]);
    await started(fake);
    fake.sessions.push(session({ name: undefined, state: 'idle' }));
    fake.set('c_work0001', {}, 'began');
    await new Promise((resolve) => setTimeout(resolve, 200));
    const untitled = mossPeers()[1][1];
    assert.match(untitled, /^moss:session-m[0-9a-f]{2}$/);
    fake.set('c_work0001', { name: 'Fix the login page' }, 'began');
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.match(mossPeers()[1][1], /^moss:fix-the-login-page-m[0-9a-f]{2}$/);
    const result = await sendMessage(other('api').self, untitled, 'hello');
    assert.equal(result.ok, true, JSON.stringify(result));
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
    fake.fails = [{ code: 'not_yet', message: 'still starting' }];
    await started(fake);
    const result = await sendMessage(other('api').self, 'moss:mochi', 'hello');
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(fake.asked, 2);
    assert.equal(fake.sent.length, 1);
  });

  test('a session that ended is offline to the sender', async () => {
    const fake = moss();
    await started(fake);
    fake.set('c_work0001', { state: 'ended' }, 'ended');
    await new Promise((resolve) => setTimeout(resolve, 200));
    const gone = await sendMessage(other('api').self, 'moss-c_work0001', 'hello');
    assert.ok(!gone.ok && /offline \(session not running\)/.test(gone.error), JSON.stringify(gone));
    assert.equal(fake.asked, 0);
  });

  test('a session that ends just before a message reaches it is not started again for it', async () => {
    const fake = moss();
    await started(fake);
    fake.set('c_work0001', { state: 'ended' }); // nobody told the plugin yet
    const result = await sendMessage(other('api').self, 'moss-c_work0001', 'hello');
    assert.ok(!result.ok && /offline/.test(result.error), JSON.stringify(result));
    assert.equal(fake.asked, 0);
  });

  test('what MOSS refuses is said to the sender at once, in its words: a paused bot, a session with telepathy turned off', async () => {
    const fake = moss();
    await started(fake);
    const { self } = other('api');
    fake.fails = [
      { code: 'bot_asleep', message: "can't reach the environment running mochi's conversation" },
      { code: 'refused', message: 'c_work0001 has telepathy turned off, so nothing was sent' },
    ];
    const from = Date.now();
    const paused = await sendMessage(self, 'moss:mochi', 'hello');
    assert.ok(!paused.ok && /moss:mochi .*can't take it: its bot is paused or asleep/.test(paused.error), JSON.stringify(paused));
    const off = await sendMessage(self, 'moss-c_work0001', 'hello');
    assert.ok(!off.ok && /can't take it: c_work0001 has telepathy turned off, so nothing was sent\. Nothing was left in its inbox\.$/.test(off.error), JSON.stringify(off));
    assert.ok(Date.now() - from < 5000);
    assert.deepEqual([fake.asked, fake.sent.length], [2, 0]);
    for (const id of ['moss-c_work0001', 'moss-b_mochi']) assert.deepEqual(fs.readdirSync(inboxDir(id)), []);
  });

  test('a session MOSS runs on another agent is listed once, by its name in MOSS; an agent started in a terminal there is its own', async () => {
    // `ps` as it would be with MOSS at pid `engine`: its Claude Code session, its OpenCode one, and a Claude in its terminal.
    const engine = process.pid;
    const rows = [
      [engine, 1, 'moss', 'moss'],
      [900001, engine, 'node', 'node /opt/bin/claude-agent-acp'],
      [900002, 900001, 'claude', 'claude --output-format stream-json'],
      [900003, engine, 'opencode', 'opencode acp'],
      [900004, engine, '/bin/zsh', '-zsh'],
      [900005, 900004, 'claude', 'claude'],
      [900006, 900002, '/bin/zsh', '/bin/zsh -c codex exec hi'],
      [900007, 900006, 'codex', 'codex exec hi'],
    ];
    const start = 'Thu Jan  1 10:00:00 2027';
    const ps = path.join(sb.home, '..', 'ps');
    fs.writeFileSync(ps, `#!${process.execPath}\nconst rows = ${JSON.stringify(rows)};\nfor (const [pid, ppid, comm, args] of rows) console.log(process.argv.join(' ').includes('comm=') ? \`\${pid} \${ppid} ${start} \${comm}\` : \`\${pid} \${args}\`);\n`, { mode: 0o755 });
    const before = process.env.TELEPATHY_PS_BIN;
    process.env.TELEPATHY_PS_BIN = ps;
    clearProcessListCache();
    try {
      fs.mkdirSync(sb.home, { recursive: true });
      assert.equal(runsInMoss('claude', 900002), false, 'no MOSS with telepathy runs');
      fs.writeFileSync(mossEngineFile(), JSON.stringify({ pid: engine, start: start.replace(/\s+/g, ' ') }));
      assert.deepEqual(
        [runsInMoss('claude', 900002), runsInMoss('opencode', 900003), runsInMoss('claude', 900005), runsInMoss('codex', 900007)],
        [true, true, false, false],
      );
    } finally {
      if (before === undefined) delete process.env.TELEPATHY_PS_BIN;
      else process.env.TELEPATHY_PS_BIN = before;
      clearProcessListCache();
    }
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
    const thread = await host.send({ session: { id: 't_run', kind: 'side-thread', bot: 'mochi' }, address: 'grok:api', text: 'And the footer' });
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

  test('a session whose telepathy is older than MOSS support is not written to: it could not read the message', async () => {
    const fake = moss();
    const host = await started(fake);
    const old = other('old');
    registerPresence('grok', process.pid, { cwd: '/tmp/elsewhere' }, old.self.id);
    const file = path.join(sb.home, 'peers', old.self.id, 'presence.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), version: '0.17.2' }));
    assert.match((await host.list())[0].about!, /^can't be written to until its telepathy is 0\.18\.0/);
    const answer = await host.send({ session: { id: 'b_mochi', kind: 'bot', bot: 'mochi' }, address: 'grok:old', text: 'hello' });
    assert.ok('refused' in answer && /runs telepathy 0\.17\.2, which doesn't know MOSS/.test(answer.refused), JSON.stringify(answer));
    assert.deepEqual(old.got, []);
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
