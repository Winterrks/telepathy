import { agentLabel } from '../core/agents.ts';
import { argvFlag } from '../core/argv.ts';
import { beginToolCall, confirmAbortMs, confirmGraceMs } from '../core/confirm.ts';
import { sendMessage } from '../core/deliver.ts';
import { deliveryHint } from '../core/listing.ts';
import { isPeerAlive, listPeers, type Peer, readPeer } from '../core/peers.ts';
import { procStart } from '../core/proc.ts';
import { peerStatus } from '../core/status.ts';
import { remoteListings } from '../bridge/remote.ts';
import { VERSION } from '../core/version.ts';
import type { Contact } from './api.ts';

const HELP = `telepathy moss: what telepathy's MOSS plugin runs outside MOSS's sandbox. You don't need it yourself.

  telepathy moss hello --pid <pid>
  telepathy moss peers
  telepathy moss send --as <moss peer> --to <address> --until <epoch ms>   (the message on stdin)

Each prints one JSON object.`;

/** MOSS shows a plugin's contacts up to this many. */
const CONTACTS_MAX = 100;

async function readStdin(): Promise<string> {
  const parts: Buffer[] = [];
  for await (const chunk of process.stdin) parts.push(chunk as Buffer);
  return Buffer.concat(parts).toString('utf8');
}

function contactOf(peer: Peer, address: string, status: string | undefined, hint: string | undefined): Contact {
  const about = [agentLabel(peer.agent), peer.cwd ? `in ${peer.cwd}` : '', hint ?? ''].filter(Boolean).join(', ');
  return { address, name: peer.name.slice(0, 80), ...(status ? { status: status.slice(0, 40) } : {}), about: about.slice(0, 200) };
}

/** Everyone a MOSS session can write to through telepathy. MOSS lists its own bots and sessions itself, on every device. */
export function mossContacts(): Contact[] {
  const local = listPeers().filter((p) => p.agent !== 'moss');
  // Two sessions of one name are told apart by their ref, as telepathy's own listing does.
  const shared = (p: Peer) => local.some((other) => other.id !== p.id && other.address === p.address);
  const rows = local.map((p) => contactOf(p, shared(p) ? p.id : p.address, peerStatus(p)?.status, deliveryHint(p)));
  for (const { peers } of remoteListings()) {
    for (const { peer, status, delivery } of peers) if (peer.agent !== 'moss') rows.push(contactOf(peer, peer.address, status, delivery));
  }
  return rows.slice(0, CONTACTS_MAX);
}

export async function mossCommand(argv: string[]): Promise<number> {
  const [sub, ...rest] = argv;
  const answer = (value: object) => console.log(JSON.stringify(value));
  if (sub === 'hello') {
    answer({ version: VERSION, start: procStart(Number(argvFlag(rest, '--pid'))) });
    return 0;
  }
  if (sub === 'peers') {
    answer({ contacts: mossContacts() });
    return 0;
  }
  if (sub === 'send') {
    const as = argvFlag(rest, '--as');
    const to = argvFlag(rest, '--to');
    const until = Number(argvFlag(rest, '--until'));
    if (!as || !to || !Number.isFinite(until)) throw new Error('Usage: telepathy moss send --as <moss peer> --to <address> --until <epoch ms>');
    const self = readPeer(as);
    if (!self || self.agent !== 'moss' || !isPeerAlive(self)) {
      answer({ error: `${as} is not a MOSS session telepathy knows.` });
      return 1;
    }
    // MOSS waits 30 s where telepathy otherwise waits 110: the message is confirmed in that time, or withdrawn and said to have failed.
    process.env.TELEPATHY_CONFIRM_GRACE_MS ??= '3000';
    beginToolCall(until - confirmAbortMs() - confirmGraceMs());
    const result = await sendMessage(self, to, await readStdin());
    answer(result.ok ? { status: result.status } : { error: result.error });
    return result.ok ? 0 : 1;
  }
  if (!sub || sub === 'help' || sub === '--help') {
    console.log(HELP);
    return 0;
  }
  console.error(`Unknown moss command ${JSON.stringify(sub)}.\n\n${HELP}`);
  return 1;
}
