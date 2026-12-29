import fs from 'node:fs';
import { startAcpSession } from './host.ts';
import { liveSettings } from './controls.ts';
import { modelName, readOffer, type Offer } from '../agent/configure.ts';
import { runningEntries } from '../agent/spec.ts';
import { acpArgs, binPath, canonicalRunAgent, harnesses, type Harness, resolvedAcpBin } from '../cli/harnesses.ts';
import { launchEnv } from '../cli/launch.ts';
import { type Agent, withoutSessionMarkers } from '../core/agents.ts';
import { envDurationMs } from '../core/paths.ts';
import { sandboxSpawnBlock } from '../core/sandbox-launch.ts';

export interface HarnessOptions {
  harness: Agent;
  installed: boolean;
  models: string[];
  /** Which version an id stands for, for the ids that have none: `{ opus: 'Opus 5.6' }`. */
  modelNames?: Record<string, string>;
  efforts: string[];
  source?: 'session' | 'probe';
  note?: string;
}

export function selectedHarness(name?: string): Agent | undefined {
  if (name === undefined) return;
  const agent = typeof name === 'string' && canonicalRunAgent(name.trim().toLowerCase());
  if (!agent || !harnesses().some((h) => h.agent === agent && h.acp)) throw new Error(`Unknown ACP harness "${name}".`);
  return agent;
}

function describe(agent: Agent, offer: Offer, source: HarnessOptions['source']): HarnessOptions {
  const values = (field: 'model' | 'effort') => [...new Set(offer[field]?.choices.map((c) => c.value) ?? [])];
  const named = (offer.model?.choices ?? []).flatMap((c) => {
    const name = modelName(c);
    return name ? [[c.value, name] as const] : [];
  });
  return {
    harness: agent, installed: true, source, models: values('model'),
    ...(named.length ? { modelNames: Object.fromEntries(named) } : {}),
    efforts: values('effort'),
  };
}

// Do not start a second adapter when an active host has the choices. Prefer session/options to session/new.
// No prompts, no authentication flow, no Telepathy server or ACP permission grants.
const probes = new Map<string, Promise<HarnessOptions>>();

async function probe(h: Harness, bin: string, cwd: string): Promise<HarnessOptions> {
  const key = JSON.stringify([h.agent, cwd, bin]);
  const existing = probes.get(key);
  if (existing) return existing;
  const run = async (): Promise<HarnessOptions> => {
    const timeout = envDurationMs('TELEPATHY_OPTIONS_TIMEOUT_MS', 8000);
    const started = Date.now();
    try {
      const session = await startAcpSession({
        agent: h.agent, bin, cwd, args: acpArgs(h.acp!, bin), headless: true, mcp: false,
        env: { ...withoutSessionMarkers(launchEnv(h.agent)), TELEPATHY_DISABLED: '1', TELEPATHY_AUTO_UPDATE: '0' },
        optionsOnly: true,
        emit: () => {}, stream: () => {}, askPermission: async () => false, probeTimeoutMs: timeout,
      });
      try {
        return describe(h.agent, readOffer(session.created), 'probe');
      } finally {
        session.close();
      }
    } catch (err) {
      // Adapter errors can contain stderr with credentials or personal data. Report a category only.
      const note = Date.now() - started >= timeout ? 'ACP discovery timed out'
        : /auth|sign.in|log.in|logged in|api key/i.test((err as Error).message) ? 'sign in with the harness first'
        : 'the ACP adapter did not open a session';
      return { harness: h.agent, installed: true, models: [], efforts: [], note };
    }
  };
  const promise = run().finally(() => probes.delete(key));
  probes.set(key, promise);
  return promise;
}

/** The program was replaced after `since`, so a session started before then does not know what it offers now. */
function updatedSince(bin: string, since = 0): boolean {
  try {
    return fs.statSync(binPath(bin) ?? bin).ctimeMs > since;
  } catch {
    return false;
  }
}

export async function localOptions(filter?: string, cwd = process.cwd()): Promise<HarnessOptions[]> {
  const selected = selectedHarness(filter);
  if (!fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) cwd = process.cwd();
  const available = harnesses().filter((h) => h.acp && (!selected || h.agent === selected));
  const live = runningEntries().filter((e) => e.state?.control);
  const result: HarnessOptions[] = [];
  let i = 0;
  const next = async () => {
    while (i < available.length) {
      const index = i++;
      const h = available[index];
      const acp = h.acp!;
      const bin = resolvedAcpBin(acp);
      if (!bin || sandboxSpawnBlock(bin)) {
        result[index] = { harness: h.agent, installed: false, models: [], efforts: [], note: `${acp.bin} is not installed on PATH` };
        continue;
      }
      const entry = live.find((e) => e.spec.harness === h.agent && e.spec.cwd === cwd) ?? live.find((e) => e.spec.harness === h.agent);
      const settings = entry && liveSettings(entry.dir);
      if (settings?.offer && !updatedSince(bin, settings.since)) result[index] = describe(h.agent, settings.offer, 'session');
      else {
        const fresh = await probe(h, bin, cwd);
        result[index] = fresh.note && settings?.offer ? describe(h.agent, settings.offer, 'session') : fresh;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, available.length) }, next));
  return result;
}
