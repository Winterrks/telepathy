import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findRollout } from './codex-activity.ts';
import { withCodexDaemon } from './codex-daemon.ts';
import { codexBlocked } from './codex-hooks.ts';
import type { Install } from './installs.ts';
import { configuredEnv, peerDir, readJson, stateDir, writeJsonAtomic } from './paths.ts';
import { lastActivity, listPeers, type Peer } from './peers.ts';
import type { InstallResult } from './plugin-files.ts';

/**
 * Codex refuses a plugin's hooks from the moment its files change until the new files are approved, and a session that
 * is already open takes an approval only from inside its own process. telepathy can approve through Codex's shared
 * background server, which runs the terminal sessions, but not inside the ChatGPT app: a session open there would get
 * messages late until the app restarts. So Codex's copy only changes when no such session is in use:
 *
 * - Codex refreshes a Git marketplace on its own, which replaced the files minutes after a release. The marketplace is
 *   therefore set to the release tag that is installed; Codex leaves a fixed ref alone.
 * - telepathy's own update moves that tag, and waits while a session it can't approve in was used in the last day. It
 *   doesn't wait longer than a week: an app that is never closed would otherwise never get an update.
 */

const REPO = 'Winterrks/telepathy';
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_WAIT_MS = 7 * DAY_MS;

type Run = (step: { cmd: string; args: string[] }) => Promise<InstallResult>;

const codexHome = () => configuredEnv('CODEX_HOME') || path.join(os.homedir(), '.codex');
const waitFile = () => path.join(stateDir(), 'codex-waits.json');
export const tagOf = (version: string) => `v${version}`;

/** Codex's copy waits for open sessions to end. Auto-update then looks again every hour instead of once a day. */
export const codexWaits = (): boolean => fs.existsSync(waitFile());

/**
 * Where Codex gets this marketplace from, when that is telepathy's own repository at its newest commit or at one of
 * its release tags. Undefined for a local folder, a fork or a ref someone chose, which are left as they are.
 */
export function releaseSource(marketplace: string): { tag?: string } | undefined {
  let config: string;
  try {
    config = fs.readFileSync(path.join(codexHome(), 'config.toml'), 'utf8');
  } catch {
    return undefined;
  }
  const lines = config.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === `[marketplaces.${marketplace}]` || line.trim() === `[marketplaces."${marketplace}"]`);
  if (start < 0) return undefined;
  const value = (key: string) => {
    for (const line of lines.slice(start + 1)) {
      if (/^\s*\[/.test(line)) return undefined;
      const match = /^\s*([\w-]+)\s*=\s*["']([^"']*)["']/.exec(line);
      if (match?.[1] === key) return match[2];
    }
    return undefined;
  };
  if (!new RegExp(`^(?:https://github\\.com/)?${REPO}(?:\\.git)?$`, 'i').test(value('source') ?? '')) return undefined;
  const ref = value('ref');
  if (!ref) return {};
  return /^v\d+\.\d+\.\d+/.test(ref) ? { tag: ref } : undefined;
}

/** The release tag exists on GitHub and holds this version. A version reaches main a little before its tag. */
async function released(version: string): Promise<boolean> {
  const base = (process.env.TELEPATHY_RAW_URL || `https://raw.githubusercontent.com/${REPO}`).replace(/\/$/, '');
  try {
    const res = await fetch(`${base}/${tagOf(version)}/package.json`, { signal: AbortSignal.timeout(8_000) });
    return res.ok && ((await res.json()) as { version?: unknown }).version === version;
  } catch {
    return false;
  }
}

/** The threads Codex's shared background server has loaded: an approval made through it reaches those. */
async function daemonThreads(): Promise<Set<string>> {
  if (codexBlocked()) return new Set();
  try {
    return await withCodexDaemon('codex', process.env, 5_000, async (rpc) => {
      const result = (await rpc.request('thread/loaded/list', {})) as { data?: unknown } | undefined;
      return new Set(Array.isArray(result?.data) ? result.data.filter((id): id is string => typeof id === 'string') : []);
    });
  } catch {
    return new Set();
  }
}

function lastUsed(peer: Peer): number {
  const log = findRollout(peer.codexHome ?? codexHome(), peer.sessionId as string);
  return Math.max(lastActivity(peer.id), log ? (fs.statSync(log, { throwIfNoEntry: false })?.mtimeMs ?? 0) : 0);
}

/** Open Codex sessions, used in the last day, whose hooks would stop until their app restarts. */
async function sessionsInTheWay(now: number): Promise<Peer[]> {
  // An agent telepathy hosts gets its messages from its host, not from the hooks.
  const open = listPeers().filter((peer) =>
    peer.agent === 'codex' && peer.sessionId && !fs.existsSync(path.join(peerDir(peer.id), 'hosted.json')) && now - lastUsed(peer) < DAY_MS);
  if (!open.length) return open;
  const reachable = await daemonThreads();
  return open.filter((peer) => !reachable.has(peer.sessionId as string));
}

/** Why Codex's copy has to stay as it is for now, or undefined when it can change. */
export async function codexUpdateWaits(install: Install, target: string, { force = false, now = Date.now() } = {}): Promise<string | undefined> {
  if (install.marketplace === 'telepathy' && releaseSource('telepathy')?.tag && !(await released(target))) {
    return `stays on ${install.version} for now: ${target} is not on GitHub's release page yet.`;
  }
  const sessions = force ? [] : await sessionsInTheWay(now);
  if (!sessions.length) {
    fs.rmSync(waitFile(), { force: true });
    return undefined;
  }
  const since = Date.parse(readJson<{ since?: string }>(waitFile())?.since ?? '');
  if (now - since > MAX_WAIT_MS) {
    fs.rmSync(waitFile(), { force: true });
    return undefined;
  }
  if (Number.isNaN(since)) writeJsonAtomic(waitFile(), { since: new Date(now).toISOString() });
  const names = sessions.slice(0, 3).map((peer) => peer.address).join(', ') + (sessions.length > 3 ? ` and ${sessions.length - 3} more` : '');
  return (
    `stays on ${install.version} for now: updating it to ${target} would delay messages to ${names}, open in the ChatGPT app or another Codex window. ` +
    'It updates by itself later. To do it now, quit that app and run `telepathy update` again, or run `telepathy update --force` and restart the app afterwards.'
  );
}

/** Points the marketplace at a release tag. When that fails, what it pointed at before is put back. */
async function setTag(marketplace: string, tag: string, before: { tag?: string }, run: Run): Promise<InstallResult> {
  const add = (ref?: string) => run({ cmd: 'codex', args: ['plugin', 'marketplace', 'add', REPO, ...(ref ? ['--ref', ref] : [])] });
  const removed = await run({ cmd: 'codex', args: ['plugin', 'marketplace', 'remove', marketplace] });
  if (!removed.ok) return removed;
  const added = await add(tag);
  if (added.ok) return added;
  const back = await add(before.tag);
  return back.ok ? added : { ...added, output: `${added.output}\ncould not put telepathy's marketplace back; run \`codex plugin marketplace add ${REPO}\`` };
}

/**
 * Keeps Codex on the version it has, so it doesn't replace the files under an open session by itself. The installed
 * files don't change. Undefined when there is nothing to do, or the installed version has no release.
 */
export async function keepCodexVersion(install: Install, run: Run): Promise<InstallResult | undefined> {
  const marketplace = install.marketplace;
  // `codex plugin marketplace add` names it after the repository, so another name can't be put back.
  const source = marketplace === 'telepathy' ? releaseSource(marketplace) : undefined;
  const tag = tagOf(install.version);
  if (!marketplace || !source || source.tag === tag || !(await released(install.version))) return undefined;
  return setTag(marketplace, tag, source, run);
}

/** Moves Codex's copy to `target`. The caller has checked that no open session is in the way. */
export async function moveCodexPlugin(install: Install, target: string | undefined, run: Run): Promise<InstallResult> {
  const marketplace = install.marketplace ?? 'telepathy';
  const source = marketplace === 'telepathy' ? releaseSource(marketplace) : undefined;
  if (source && target && (await released(target))) {
    const set = await setTag(marketplace, tagOf(target), source, run);
    return set.ok ? run({ cmd: 'codex', args: ['plugin', 'add', `telepathy@${marketplace}`] }) : set;
  }
  if (source?.tag) return { ok: false, output: `could not find ${target ?? 'the newest version'} on GitHub` };
  return run({ cmd: 'codex', args: ['plugin', 'marketplace', 'upgrade', marketplace] });
}

/** The commands `moveCodexPlugin` runs, for `--dry-run`. */
export function describeCodexMove(install: Install, target?: string): string[] {
  const marketplace = install.marketplace ?? 'telepathy';
  if (!target || marketplace !== 'telepathy' || !releaseSource(marketplace)) return [`codex plugin marketplace upgrade ${marketplace}`];
  return [`codex plugin marketplace remove ${marketplace}`, `codex plugin marketplace add ${REPO} --ref ${tagOf(target)}`, `codex plugin add telepathy@${marketplace}`];
}
