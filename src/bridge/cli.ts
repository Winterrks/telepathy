import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { ensureWeb } from '../web/launch.ts';
import { automaticWebEnabled } from '../web/runtime.ts';
import { resolveArgvPath } from '../cli/entry.ts';
import { beginToolCall, confirmAbortMs, confirmGraceMs } from '../core/confirm.ts';
import { deliverLocal } from '../core/deliver.ts';
import { isNewer } from '../core/installs.ts';
import { formatAgo } from '../core/listing.ts';
import type { Message, Party } from '../core/messages.ts';
import { ensureDir, readJson, writeJsonAtomic } from '../core/paths.ts';
import { listPeers, peerRef } from '../core/peers.ts';
import { withProcessSnapshot } from '../core/proc.ts';
import { peerStatus, statusText } from '../core/status.ts';
import { VERSION } from '../core/version.ts';
import { agentsAllowed, setAgentsAllowed } from './agents.ts';
import { hello, pairCall } from './client.ts';
import { commitment, confirmMac, macEqual, newKeyPair, pairKey, randomNonce, shortCode, type PairTranscript } from './crypto.ts';
import { type DaemonRecord, readDaemon, readSettings, runDaemon, writeSettings } from './daemon.ts';
import {
  bridgeDir,
  bridgePort,
  deviceIdentity,
  forgetDevice,
  isOnline,
  keepRunningFile,
  manualHosts,
  pairingDir,
  PROTOCOL,
  readRemoteState,
  type RemoteDevice,
  recentEvents,
  renameDevice,
  safeName,
  setManualHosts,
  trustDevice,
  trustedDevices,
} from './state.ts';

export const BRIDGE_HELP = `telepathy bridge: reach agent sessions on your other devices.

  telepathy bridge start [--no-lan] [--no-tailscale] [--no-mdns]
  telepathy bridge stop
  telepathy bridge status            this device, and the devices it can reach
  telepathy bridge watch [--once]    live view of devices, sessions and messages
  telepathy bridge pair              accept a pairing on this device
  telepathy bridge pair <device|host[:port]>
  telepathy bridge forget <device>
  telepathy bridge add <host[:port]> / remove <host[:port]>
  telepathy bridge name <name>       what other devices call this one
  telepathy bridge allow-agents <device>   let that device's sessions start agents here (start_agent)
  telepathy bridge deny-agents <device>

Devices of your own Tailscale user are trusted as soon as both run the bridge. Other devices, such as one on
the same Wi-Fi, are paired once: both screens show the same 6-digit code and you confirm it on each.
A session on another device is addressed as <agent>:<name>@<device>, for example codex:api-c3f@laptop.`;

export async function bridgeCommand(argv: string[]): Promise<number> {
  const [sub, ...rest] = argv;
  switch (sub) {
    case undefined:
    case 'status':
      console.log(render(false));
      return 0;
    case 'start':
      return start(rest);
    case 'stop':
      return stop();
    case 'run':
      return runDaemon();
    case 'watch':
      return watch(rest.includes('--once'));
    case 'pair':
      return rest[0] ? pairWith(rest[0]) : acceptPairing();
    case 'forget':
      return forget(rest[0]);
    case 'add':
    case 'remove':
      return hosts(sub, rest[0]);
    case 'name':
      if (!rest[0]) return usage();
      console.log(`This device is now called ${renameDevice(rest[0]).name}. Restart the bridge so others see it.`);
      return 0;
    case 'deliver':
      return deliverFromStdin();
    case 'allow-agents':
    case 'deny-agents':
      return agentsAllowance(sub === 'allow-agents', rest[0]);
    case '--help':
    case 'help':
      console.log(BRIDGE_HELP);
      return 0;
    default:
      return usage();
  }
}

function usage(): number {
  console.error(BRIDGE_HELP);
  return 1;
}

const selfCommand = (...args: string[]) => ({
  cmd: process.execPath,
  args: [...process.execArgv, resolveArgvPath(process.argv[1] ?? ''), ...args],
});

async function start(flags: string[]): Promise<number> {
  const settings = readSettings();
  if (flags.includes('--no-lan')) settings.lan = false;
  if (flags.includes('--no-tailscale')) settings.tailscale = false;
  if (flags.includes('--no-mdns')) settings.mdns = false;
  const running = readDaemon();
  if (!running || flags.length) writeSettings(settings);
  if (running) {
    // The bridge may predate automatic dashboard startup. Reuse it and bring up only the missing web UI.
    if (automaticWebEnabled()) await ensureWeb(true).catch(() => undefined);
    console.log(render(false));
    return 0;
  }
  ensureDir(bridgeDir());
  const log = fs.openSync(path.join(bridgeDir(), 'daemon.log'), 'a', 0o600);
  const { cmd, args } = selfCommand('bridge', 'run');
  const child = spawn(cmd, args, { detached: true, stdio: ['ignore', log, log], env: process.env });
  child.unref();
  fs.closeSync(log);
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (readDaemon()) {
      console.log(render(false));
      return 0;
    }
    if (child.exitCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  console.error(`telepathy bridge: the daemon did not start. See ${path.join(bridgeDir(), 'daemon.log')}.`);
  return 1;
}

async function stop(): Promise<number> {
  // Stopped on purpose: nothing starts it again until `telepathy bridge start`.
  fs.rmSync(keepRunningFile(), { force: true });
  const daemon = readDaemon();
  if (!daemon) {
    console.log('telepathy bridge is not running.');
    return 0;
  }
  process.kill(daemon.pid, 'SIGTERM');
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && readDaemon()) await new Promise((resolve) => setTimeout(resolve, 100));
  console.log('telepathy bridge stopped.');
  return 0;
}

function forget(name: string | undefined): number {
  if (!name) return usage();
  const q = name.toLowerCase();
  const device =
    readRemoteState()?.devices.find((d) => d.slug === q || d.name.toLowerCase() === q || d.id === q) ??
    Object.values(trustedDevices()).find((d) => d.name.toLowerCase() === q || d.id === q);
  if (!device || !forgetDevice(device.id)) {
    console.error(`No paired device named "${name}".`);
    return 1;
  }
  // Pairing again later is a new trust; letting it start agents is asked again too.
  setAgentsAllowed(device.id, device.name, false);
  console.log(`Forgot ${device.name}. It can no longer reach this device unless it is on your tailnet.`);
  return 0;
}

/**
 * Whether a device's sessions may start agents here. Trust alone lets a device put messages into sessions that
 * already run; starting a program on this machine is a separate yes.
 */
function agentsAllowance(allow: boolean, name: string | undefined): number {
  if (!name) return usage();
  const q = name.toLowerCase();
  const allowed = agentsAllowed();
  const device =
    readRemoteState()?.devices.find((d) => d.trusted && (d.slug === q || d.name.toLowerCase() === q || d.id === q)) ??
    Object.values(trustedDevices()).find((d) => d.name.toLowerCase() === q || d.id === q) ??
    (allow ? undefined : Object.entries(allowed).map(([id, a]) => ({ id, name: a.name })).find((d) => d.name.toLowerCase() === q || d.id === q));
  if (!device) {
    console.error(`No trusted device named "${name}". \`telepathy bridge status\` lists them.`);
    return 1;
  }
  setAgentsAllowed(device.id, device.name, allow);
  console.log(
    allow
      ? `Sessions on ${device.name} can now start agents on this device with start_agent. They run here in their harness's auto mode, as if you had started them. Undo with \`telepathy bridge deny-agents ${name}\`.`
      : `Sessions on ${device.name} can no longer start agents here. Agents it started keep running until they stop.`,
  );
  return 0;
}

function hosts(sub: 'add' | 'remove', host: string | undefined): number {
  if (!host) return usage();
  const list = manualHosts();
  setManualHosts(sub === 'add' ? [...list, host] : list.filter((h) => h !== host));
  console.log(sub === 'add' ? `The bridge will look for a device at ${host}.` : `Removed ${host}.`);
  return 0;
}

/** This side shows the code, asks its user, and proves it to the device that asked. */
async function acceptPairing(): Promise<number> {
  if (!readDaemon()) {
    console.error('Start the bridge first: telepathy bridge start');
    return 1;
  }
  const self = deviceIdentity();
  const dir = ensureDir(pairingDir());
  const openFile = path.join(dir, 'open.json');
  const keepOpen = () => writeJsonAtomic(openFile, { until: Date.now() + 120_000 });
  keepOpen();
  console.log(`Pairing is open on ${self.name} for 2 minutes. On the other device run: telepathy bridge pair ${self.name}`);
  const asked = new Set<string>();
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const deadline = Date.now() + 120_000;
  try {
    while (Date.now() < deadline) {
      for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'open.json')) {
        const id = file.slice(0, -5);
        const state = readJson<{ name: string; addr: string; code: string; state: string }>(path.join(dir, file));
        if (!state) continue;
        // The name is the other side's claim. The code goes on a line of its own the name can't reach.
        state.name = safeName(state.name);
        if (state.state === 'asking' && !asked.has(id)) {
          asked.add(id);
          const answer = await rl.question(
            `A device at ${state.addr} asks to pair.\n  Code: ${state.code}\n` +
              `It calls itself "${state.name}". Does that device show exactly this code? [y/N] `,
          );
          fs.writeFileSync(path.join(dir, `${id}.decision`), /^y(es)?$/i.test(answer.trim()) ? 'yes' : 'no');
          continue;
        }
        if (asked.has(id) && (state.state === 'paired' || state.state === 'declined')) {
          fs.rmSync(path.join(dir, file), { force: true });
          if (state.state === 'paired') {
            console.log(`Paired with ${state.name}. Its sessions appear in list_peers within a few seconds.`);
            return 0;
          }
          console.log(`Not paired with ${state.name}.`);
          return 1;
        }
      }
      keepOpen();
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    console.log('Pairing closed: no device asked in time.');
    return 1;
  } finally {
    rl.close();
    fs.rmSync(openFile, { force: true });
  }
}

/** This side commits to its key, compares the code with its user, then proves it holds the key. */
async function pairWith(target: string): Promise<number> {
  const q = target.toLowerCase();
  const known = readRemoteState()?.devices.find((d) => d.slug === q || d.name.toLowerCase() === q || d.id === q);
  const addr = known?.addr ?? (target.includes(':') ? target : `${target}:${bridgePort()}`);
  const there = await hello(addr, 3000);
  if (!there) {
    console.error(`No telepathy bridge answered at ${addr}. Start it there with: telepathy bridge start`);
    return 1;
  }
  if (there.protocol !== PROTOCOL) {
    console.error(`${there.name} runs telepathy ${there.version}, which this one (${VERSION}) can't talk to. Update both to the same version, then pair.`);
    return 1;
  }
  if (Object.hasOwn(trustedDevices(), there.id)) {
    console.log(`Already paired with ${there.name}.`);
    return 0;
  }
  if (!there.pairing) {
    console.error(`Pairing is not open on ${there.name}. Run \`telepathy bridge pair\` there first, then run this again.`);
    return 1;
  }
  const self = deviceIdentity();
  const keys = newKeyPair();
  const nonce = randomNonce();
  try {
    const started = await pairCall<{ session: string; id: string; name: string; publicKey: string; nonce: string }>(
      addr,
      '/v1/pair/start',
      { id: self.id, name: self.name, commit: commitment(keys.publicKey, nonce) },
      5000,
    );
    if (started.id !== there.id) throw new Error('the device changed during pairing');
    await pairCall(addr, '/v1/pair/reveal', { session: started.session, publicKey: keys.publicKey, nonce }, 5000);
    const transcript: PairTranscript = {
      initiatorId: self.id,
      responderId: started.id,
      initiatorKey: keys.publicKey,
      responderKey: started.publicKey,
      initiatorNonce: nonce,
      responderNonce: started.nonce,
    };
    const key = pairKey(keys, started.publicKey, transcript);
    const code = shortCode(transcript);
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    let answer: string;
    try {
      answer = await rl.question(
        `Pairing with the device at ${addr}.\n  Code: ${code}\nIt calls itself "${safeName(started.name)}". Does it show exactly this code? [y/N] `,
      );
    } finally {
      rl.close();
    }
    if (!/^y(es)?$/i.test(answer.trim())) {
      console.log('Not paired.');
      return 1;
    }
    console.log(`Waiting for ${safeName(started.name)} to confirm…`);
    const done = await pairCall<{ mac: string }>(
      addr,
      '/v1/pair/confirm',
      { session: started.session, mac: confirmMac(key, 'initiator'), port: bridgePort() },
      130_000,
    );
    if (!macEqual(done.mac, confirmMac(key, 'responder'))) throw new Error('the other device could not prove the code');
    trustDevice({ id: started.id, name: safeName(started.name), key, pairedAt: new Date().toISOString(), addr });
    console.log(`Paired with ${safeName(started.name)}. Its sessions appear in list_peers within a few seconds.`);
    return 0;
  } catch (err) {
    console.error(`Pairing failed: ${(err as Error).message}`);
    return 1;
  }
}

/**
 * `bridge deliver`: one message a trusted device relayed, read from stdin, delivered here under the confirm
 * rules with the sender's remaining time. Prints one JSON line for the daemon.
 */
async function deliverFromStdin(): Promise<number> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const input = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
    from: Party;
    to: string;
    body: string;
    budgetMs: number;
    kind?: Message['kind'];
    transcript?: string;
  };
  // The confirm clock ends at the sender's deadline less the network margin, not 110s from now.
  beginToolCall(Date.now() + input.budgetMs - (confirmAbortMs() + confirmGraceMs()));
  const result = await deliverLocal(input.from, input.to, input.body, undefined, {
    ...(input.kind ? { kind: input.kind } : {}),
    ...(input.transcript ? { transcript: input.transcript } : {}),
  });
  const out = result.ok
    ? {
        ok: true,
        status: result.status,
        messageId: result.message.id,
        recipient: { id: result.recipient.id, agent: result.recipient.agent, name: result.recipient.name, address: result.recipient.address },
      }
    : { ok: false, error: result.error };
  process.stdout.write(JSON.stringify(out) + '\n');
  return 0;
}

async function watch(once: boolean): Promise<number> {
  if (once || !process.stdout.isTTY) {
    console.log(render(true));
    return 0;
  }
  const draw = () => process.stdout.write(`\x1b[2J\x1b[H${render(true)}\n\n(Ctrl-C to quit)`);
  draw();
  const timer = setInterval(draw, 1000);
  return await new Promise<number>((resolve) => {
    process.once('SIGINT', () => {
      clearInterval(timer);
      process.stdout.write('\n');
      resolve(0);
    });
  });
}

/**
 * Other devices could not connect to this one. Messages still flow over the connection this device keeps open,
 * but the cause is usually a firewall, and on macOS the usual one is the application firewall holding `node`.
 */
function firewallHint(port: number): string[] {
  const lines = ['This device does not accept connections from other devices. Messages still go both ways over the connection it opens.'];
  if (process.platform !== 'darwin') return [...lines, `To let devices connect directly, allow incoming TCP port ${port} in this device's firewall.`];
  let node = process.execPath;
  try {
    node = fs.realpathSync(node);
  } catch {
    // the path as it is
  }
  const fw = '/usr/libexec/ApplicationFirewall/socketfilterfw';
  return [
    ...lines,
    'To let devices connect directly, allow incoming connections for node (System Settings → Network → Firewall → Options), or run:',
    `  sudo ${fw} --add "${node}"`,
    `  sudo ${fw} --unblockapp "${node}"`,
    'A new node version (brew upgrade node) needs this again.',
  ];
}

const names = (list: string[]) => (list.length < 3 ? list.join(' and ') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);

/** What the running bridge says about its version: a restart it is waiting for, or one that failed. */
function versionLines(daemon: DaemonRecord, now: number): string[] {
  if (!daemon.version) {
    return ['This bridge started before telepathy 0.11.2 and does not restart into updates. Restart it once: telepathy bridge stop && telepathy bridge start'];
  }
  const restart = daemon.restart;
  if (restart?.at) {
    const behind = restart.waitingFor.length ? ` ${names(restart.waitingFor)} ${restart.waitingFor.length === 1 ? 'does' : 'do'} not have it yet.` : '';
    return [`telepathy ${restart.into} is installed. This bridge restarts into it in ${Math.max(0, Math.round((restart.at - now) / 1000))}s.${behind}`];
  }
  if (restart) {
    const minutes = Math.max(1, Math.ceil((restart.until - now) / 60_000));
    const waiting = restart.waitingFor.length ? `once ${names(restart.waitingFor)} ${restart.waitingFor.length === 1 ? 'has' : 'have'} it too, or ` : '';
    return [`telepathy ${restart.into} is installed. This bridge restarts into it ${waiting}within ${minutes} min, together with the devices it reaches.`];
  }
  if (daemon.failedInto) {
    return [`This bridge could not restart into telepathy ${daemon.failedInto}, so it still runs ${daemon.version}. See ${path.join(bridgeDir(), 'daemon.log')}.`];
  }
  if (VERSION !== '0.0.0-dev' && daemon.version !== VERSION) {
    return [`This bridge runs telepathy ${daemon.version} and this command is ${VERSION}. The bridge restarts into the installed version by itself.`];
  }
  return [];
}

/** A device's version, when it is not the one this bridge runs. */
function versionNote(device: RemoteDevice, ours: string): string {
  const notes: string[] = [];
  if (device.version && device.version !== ours) notes.push(`telepathy ${device.version}`);
  if (device.installed) notes.push(`${device.installed} installed`);
  if (notes.length && device.autoUpdate === false) notes.push('auto-update off');
  return notes.length ? ` · ${notes.join(', ')}` : '';
}

/** A device on a protocol this one can't speak, and which side updates. */
function incompatibleLine(device: RemoteDevice, ours: string): string {
  const where = device.trusted ? (device.trust === 'tailscale' ? 'your tailnet' : 'paired') : `${device.route} ${device.addr}`;
  const theirs = device.version ?? '?';
  const fix = !device.trusted
    ? 'Pairing needs versions that match.'
    : theirs !== '?' && isNewer(theirs, ours)
      ? 'This device checks for updates and restarts into it.'
      : 'It updates when it sees this one, if its auto-update is on; `telepathy update` there updates now.';
  return `  ${device.slug} · ${where} · runs telepathy ${theirs}, which this one (${ours}) can't talk to. ${fix}`;
}

/** Status and the live view: this device, its sessions, every device the daemon has seen, and recent messages. */
function render(withMessages: boolean, now = Date.now()): string {
  const self = deviceIdentity();
  const daemon = readDaemon();
  const lines: string[] = [];
  lines.push(
    daemon
      ? `telepathy bridge${daemon.version ? ` ${daemon.version}` : ''} · ${self.name} · listening on ${daemon.listening.join(', ')}`
      : `telepathy bridge · ${self.name} · not running (telepathy bridge start)`,
  );
  if (daemon) lines.push(...versionLines(daemon, now));
  const ours = daemon?.version ?? VERSION;
  const local = withProcessSnapshot(listPeers);
  lines.push('', `This device, ${local.length} session${local.length === 1 ? '' : 's'}:`);
  for (const peer of local) {
    const status = statusText(peerStatus(peer), now);
    lines.push(`  ${peerRef(peer)}${status ? ` · ${status}` : ''}`);
  }
  const devices = readRemoteState()?.devices ?? [];
  let blocked = false;
  lines.push('', devices.length ? 'Devices:' : 'Devices: none found yet.');
  for (const device of devices) {
    const online = daemon && isOnline(device, now);
    if (online && device.incompatible) {
      lines.push(incompatibleLine(device, ours));
      continue;
    }
    if (!device.trusted) {
      lines.push(`  ${device.slug} · ${device.route} ${device.addr} · not paired (telepathy bridge pair ${device.slug})`);
      continue;
    }
    const trust = device.trust === 'tailscale' ? 'your tailnet' : 'paired';
    if (!daemon) {
      lines.push(`  ${device.slug} · ${trust} · not reachable while this device's bridge is stopped`);
      continue;
    }
    if (!online) {
      lines.push(`  ${device.slug} · ${trust} · offline, last seen ${formatAgo(now - Date.parse(device.lastSeen))}`);
      continue;
    }
    const over = device.reach === 'reverse' ? ` · over its own connection (${device.slug} does not accept connections)` : '';
    const starts = Object.hasOwn(agentsAllowed(), device.id) ? ' · may start agents here' : '';
    lines.push(
      `  ${device.slug} · ${trust} · ${device.addr} · ${device.peers.length} session${device.peers.length === 1 ? '' : 's'}${over}${starts}${versionNote(device, ours)}`,
    );
    if (device.reachesUs === 'reverse') {
      blocked = true;
      lines.push(`    ${device.slug} can't connect to this device, so it reaches it over this device's connection.`);
    }
    for (const peer of device.peers) {
      lines.push(`    ${peer.address}@${device.slug} [${peer.id}@${device.slug}]${peer.status ? ` · ${peer.status}` : ''}`);
    }
  }
  if (blocked) lines.push('', ...firewallHint(daemon?.port ?? bridgePort()));
  if (withMessages) {
    const events = recentEvents(15);
    lines.push('', events.length ? 'Messages between devices:' : 'Messages between devices: none yet.');
    for (const event of events) {
      const time = new Date(event.at).toLocaleTimeString();
      const arrow = event.dir === 'out' ? `${event.from} → ${event.to}` : `${event.to} ← ${event.from}`;
      lines.push(`  ${time}  ${event.ok ? '✓' : '✗'} ${arrow}  "${safeName(event.preview, '', 160)}"`);
    }
  }
  return lines.join('\n');
}
