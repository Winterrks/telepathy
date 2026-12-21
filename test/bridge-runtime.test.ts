import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { localPeersWire } from '../src/bridge/daemon.ts';
import { sameTailnetUser, tailnet } from '../src/bridge/tailscale.ts';
import { registerListener, registerPresence } from '../src/core/peers.ts';
import { clearProcessListCache, isSameProcess, withProcessSnapshot } from '../src/core/proc.ts';
import { makeSandbox } from './helpers.ts';

function restore(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

test('one process scan per bridge listing, with fresh PID checks for every new request', () => {
  const sb = makeSandbox();
  const home = process.env.TELEPATHY_HOME;
  const ps = process.env.TELEPATHY_PS_BIN;
  const bin = path.join(sb.codexHome, 'ps');
  const log = bin + '.log';
  const stamp = bin + '.start';
  const initial = 'Mon Dec 21 01:23:45 2026';
  const reused = 'Mon Dec 21 02:23:45 2026';
  try {
    process.env.TELEPATHY_HOME = sb.home;
    process.env.TELEPATHY_PS_BIN = bin;
    fs.writeFileSync(stamp, initial);
    fs.writeFileSync(bin, `#!/usr/bin/env node
const fs = require('node:fs');
if (!process.argv.some(arg => arg.includes('lstart'))) process.exit(1);
fs.appendFileSync(${JSON.stringify(log)}, 'p');
console.log('${process.pid} 1 ' + fs.readFileSync(${JSON.stringify(stamp)}, 'utf8') + ' qwen');
`, { mode: 0o755 });
    clearProcessListCache();
    const ids = Array.from({ length: 16 }, (_, i) => `qwen-worker-${i}`).sort();
    for (const id of ids) {
      registerPresence('qwen', process.pid, {}, id);
      registerListener('qwen', process.pid, id);
    }
    fs.writeFileSync(log, '');
    const peers = localPeersWire();
    assert.deepEqual(peers.map((peer) => peer.id), ids);
    assert.equal(fs.readFileSync(log, 'utf8'), 'p');

    fs.writeFileSync(stamp, reused);
    assert.deepEqual(localPeersWire(), []);
    assert.equal(fs.readFileSync(log, 'utf8'), 'pp');
    assert.equal(isSameProcess(process.pid, initial), false);
    assert.equal(fs.readFileSync(log, 'utf8'), 'ppp');

    assert.throws(() => withProcessSnapshot(() => {
      assert.ok(withProcessSnapshot(() => isSameProcess(process.pid, reused)));
      throw new Error('test failure');
    }), /test failure/);
    fs.writeFileSync(stamp, initial);
    assert.equal(isSameProcess(process.pid, reused), false);
    assert.equal(fs.readFileSync(log, 'utf8'), 'ppppp');
  } finally {
    clearProcessListCache();
    restore('TELEPATHY_PS_BIN', ps);
    restore('TELEPATHY_HOME', home);
    sb.cleanup();
  }
});

test('GUI-launched bridges get Tailscale JSON without changing the parent environment or device trust', async () => {
  const sb = makeSandbox();
  const previous = process.env.TELEPATHY_TAILSCALE_BIN;
  const term = process.env.TERM;
  const bin = path.join(sb.codexHome, 'tailscale');
  const log = bin + '.log';
  try {
    process.env.TELEPATHY_TAILSCALE_BIN = bin;
    delete process.env.TERM;
    fs.writeFileSync(bin, `#!/usr/bin/env node
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(log)}, process.argv[2] + ' ' + process.env.TERM + '\\n');
if (!process.env.TERM) console.log('Launching GUI');
else if (process.argv[2] === 'status') console.log(JSON.stringify({
  BackendState: 'Running', Self: { UserID: 1 }, Peer: {
    own: { HostName: 'other', TailscaleIPs: ['100.78.1.1'], UserID: 1, Online: true },
    shared: { TailscaleIPs: ['100.78.1.2'], UserID: 1, ShareeNode: true },
    different: { TailscaleIPs: ['100.78.1.3'], UserID: 2 },
  }
}));
else console.log(JSON.stringify({ Node: { User: process.argv[4] === '100.78.1.1' ? 1 : 2 } }));
`, { mode: 0o755 });
    const status = await tailnet();
    assert.deepEqual(status?.peers, [{ host: 'other', ip: '100.78.1.1', online: true }]);
    assert.equal(await sameTailnetUser('100.78.1.1', 1), true);
    assert.equal(await sameTailnetUser('100.78.1.3', 1), false);
    assert.equal(process.env.TERM, undefined);
    process.env.TERM = 'xterm-256color';
    await tailnet();
    assert.equal(fs.readFileSync(log, 'utf8'), 'status dumb\nwhois dumb\nwhois dumb\nstatus xterm-256color\n');
    process.env.TELEPATHY_TAILSCALE_BIN = '';
    assert.equal(await tailnet(), undefined);
  } finally {
    restore('TELEPATHY_TAILSCALE_BIN', previous);
    restore('TERM', term);
    sb.cleanup();
  }
});
