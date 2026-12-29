import { localOptions, selectedHarness, type HarnessOptions } from '../acp/catalog.ts';
import { type ControlCommand, type ControlResult } from '../acp/controls.ts';
import { entryFor, operatorCommand, type Range, runningFor, type SessionRow, sessionRow, type SessionView, sessionView } from '../agent/console.ts';
import { call } from './client.ts';
import { findDevice, remoteTarget } from './remote.ts';
import { bridgeAlive, isOnline, knownDevices, type RemoteDevice } from './state.ts';

/** Use the authenticated agents route in both directions. The web server itself never listens on the network. */
export type ConsoleRequest =
  | { action: 'list' }
  | { action: 'options'; harness?: string }
  | { action: 'view'; key: string; range: Range }
  | { action: 'control'; key: string; command: ControlCommand };

/** A remote request has already passed authentication and allow-agents. Restrict it to its own children. */
export async function consoleRequest(request: ConsoleRequest, device?: string) {
  switch (request?.action) {
    case 'options': return localOptions(request.harness);
    case 'list': return runningFor(device).map(sessionRow);
    case 'view': return sessionView(entryFor(request.key, device), request.range ?? {});
    case 'control': return operatorCommand(entryFor(request.key, device), request.command);
    default: throw new Error('Invalid console request.');
  }
}

async function remote<T>(device: RemoteDevice, request: ConsoleRequest, timeout: number): Promise<T> {
  if (!isOnline(device)) throw new Error(bridgeAlive() ? `${device.slug} is offline.` : 'The local bridge is offline.');
  if (device.incompatible) throw new Error(`Update the Telepathy bridge on ${device.slug}.`);
  const reply = await call<{ ok?: boolean; data?: T; error?: string }>(device, '/v1/agents', { op: 'console', request }, timeout);
  if (!reply?.ok || reply.data === undefined) {
    if (reply?.error && !/malformed request|not found/.test(reply.error)) throw new Error(reply.error);
    throw new Error(`The bridge on ${device.slug} does not support ACP controls. Update Telepathy there.`);
  }
  return reply.data;
}

function targets(name?: string): (RemoteDevice | undefined)[] {
  const match = name?.trim().toLowerCase().replace(/^@/, '');
  if (!match || match === 'all') return [undefined, ...knownDevices()];
  if (match === 'local') return [undefined];
  const device = findDevice(match);
  if (!device) throw new Error(`Unknown device "${name}".`);
  return [device];
}

export interface OptionsArgs {
  harness?: string;
  device?: string;
  environment?: string;
}
export interface DeviceOptions {
  device: string;
  harnesses: HarnessOptions[];
  error?: string;
}

export async function listOptions(args: OptionsArgs, cwd?: string): Promise<DeviceOptions[]> {
  if (args.device && args.environment && args.device !== args.environment) throw new Error('Choose a single device or environment.');
  const harness = selectedHarness(args.harness);
  return Promise.all(targets(args.device ?? args.environment).map(async (target): Promise<DeviceOptions> => {
    const device = target?.slug ?? 'local';
    try {
      const harnesses = target
        ? await remote<HarnessOptions[]>(target, { action: 'options', harness }, 40_000)
        : await localOptions(harness, cwd);
      if (!Array.isArray(harnesses)) throw new Error('Malformed ACP options.');
      return { device, harnesses };
    } catch (err) {
      return { device, harnesses: [], error: (err as Error).message };
    }
  }));
}

export function formatOptions(devices: DeviceOptions[]): string {
  return devices.map(({ device, harnesses, error }) => {
    const rows = harnesses.filter((h) => h.installed || harnesses.length === 1).map((h) => {
      const models = h.models.length ? h.models.map((id) => (h.modelNames?.[id] ? `${id} (${h.modelNames[id]})` : id)).join(', ') : 'no model selector';
      const efforts = h.efforts.length ? ` · effort: ${h.efforts.join(', ')}` : '';
      return `  ${h.harness}  ${h.note ?? models + efforts}`;
    });
    return `${device}\n${error ? '  ' + error : rows.join('\n') || '  No ACP launchers on PATH.'}`;
  }).join('\n\n');
}

const qualify = (row: SessionRow, device: RemoteDevice): SessionRow => ({
  ...row, device: device.slug, id: `${row.id}@${device.id}`, address: `${row.address}@${device.slug}`,
  ref: row.ref ? `${row.ref}@${device.slug}` : undefined,
});

export interface SessionList {
  sessions: SessionRow[];
  notices: string[];
}

export async function listSessions(device?: string): Promise<SessionList> {
  const notices: string[] = [];
  const lists = await Promise.all(targets(device).map(async (target) => {
    if (!target) return runningFor().map(sessionRow);
    try {
      const rows = await remote<SessionRow[]>(target, { action: 'list' }, 3500);
      return rows.map((row) => qualify(row, target));
    } catch (err) {
      notices.push(`${target.slug} · ${(err as Error).message}`);
      return [];
    }
  }));
  return { sessions: lists.flat().sort((a, b) => b.updatedAt - a.updatedAt), notices };
}

/** Resolve an address once. Subsequent reads and writes from a tab always use the opaque session key. */
export async function resolveSession(query: string): Promise<SessionRow> {
  const name = query.trim().replace(/^.*\[([^\]]+)\]\s*$/, '$1').toLowerCase();
  const target = remoteTarget(name);
  const { sessions, notices } = await listSessions(target?.slug ?? 'local');
  const hits = sessions.filter((row) => {
    const keys = [row.address, row.ref, row.id, row.address.split(':').slice(1).join(':')];
    return keys.some((key) => key?.toLowerCase() === name);
  });
  if (hits.length === 1) return hits[0];
  if (hits.length) throw new Error(`Multiple ACP sessions match. Use a ref: ${hits.map((row) => row.ref).join(', ')}.`);
  throw new Error(notices[0] ?? `No running Telepathy ACP session matches "${query}". Run telepathy agents to list them.`);
}

function destination(id: string) {
  if (typeof id !== 'string' || !/^[0-9a-f]{32}(@[0-9a-f]{16})?$/.test(id)) throw new Error('Invalid session id.');
  const [key, remoteId] = id.split('@');
  const target = remoteId ? knownDevices().find((device) => device.id === remoteId) : undefined;
  if (remoteId && !target) throw new Error('That device is no longer available.');
  return { key, target };
}

export async function viewSession(id: string, range: Range): Promise<SessionView> {
  const { key, target } = destination(id);
  if (!target) return sessionView(entryFor(key), range);
  const view = await remote<SessionView>(target, { action: 'view', key, range }, 8000);
  return { ...view, row: qualify(view.row, target) };
}

export async function sendCommand(id: string, command: ControlCommand): Promise<ControlResult> {
  const { key, target } = destination(id);
  return target ? remote<ControlResult>(target, { action: 'control', key, command }, 120_000) : operatorCommand(entryFor(key), command);
}
