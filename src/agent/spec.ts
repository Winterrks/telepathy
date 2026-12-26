import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Agent } from '../core/agents.ts';
import type { Party } from '../core/messages.ts';
import { ensureDir, envDurationMs, readJson, stateDir, writeJsonAtomic } from '../core/paths.ts';
import { isAlive, isSameProcess, processTable } from '../core/proc.ts';

/**
 * An agent one session started with `start_agent`: a harness in its ACP mode, hosted by a detached
 * `agent.mjs` process. Its folder is `<state>/agents/<harness>-<slug>/`: the request, the host's state,
 * the transcript, and permission requests waiting for the parent.
 */
export interface AgentSpec {
  harness: Agent;
  /** A direct CLI start has no agent parent. A run belongs to an existing terminal. */
  origin?: 'cli' | 'run';
  /** Explicitly created by this host. A terminal run can also load an existing user conversation. */
  nativeOwned?: boolean;
  slug: string;
  description: string;
  prompt: string;
  model?: string;
  effort?: string;
  /** Where it works: the caller's folder, or its own worktree. */
  cwd: string;
  isolation?: 'worktree';
  worktree?: Worktree;
  /** The session that started it. Results and permission requests go there. */
  parent: Party;
  /**
   * A session on another device started it through this device's bridge. `parent` then has that device's
   * `@<device>` on its id and address; `parentId` is the id that device knows the session by.
   */
  remote?: { device: string; parentId: string };
  /** The parent's own process, for a parent on this device: while it runs, the parent is there, whatever the registry says. */
  parentProcess?: { pid: number; procStart?: string };
  /**
   * A send resumed it after it stopped: the host loads this harness session instead of starting one, and has no
   * task to send. Kept after a failed resume, so a later send can try again.
   */
  resume?: { sessionId: string; at: string };
  createdAt: string;
}

export interface Worktree {
  repo: string;
  path: string;
  branch: string;
  /** The commit it started from. A worktree still there, with no changes, is removed at stop. */
  base: string;
}

export interface AgentState {
  status: 'starting' | 'ready' | 'failed' | 'stopped';
  pid: number;
  procStart?: string;
  error?: string;
  peerId?: string;
  address?: string;
  sessionId?: string;
  /** What was set over ACP, as `mode auto`, `model …`, `effort high`. */
  settings?: string[];
  /** Things the parent should know: no auto mode, an effort the harness has no setting for. */
  notes?: string[];
  /** A random mailbox id unique to this host lifetime. Older hosts have none. */
  control?: string;
  /** Why it stopped, and when. */
  stopReason?: string;
  stoppedAt?: string;
  /** True when the worktree had changes at stop and was kept. */
  worktreeKept?: boolean;
  /** A turn is running: a call about it can open a task that follows that turn (src/agent/mcp-tasks.ts). */
  working?: boolean;
  /** Its harness is closed until the next message (src/agent/rest.ts). It is still ready and reachable. */
  resting?: boolean;
  /** The harness has no auto mode over ACP: every permission request it makes comes to the parent, or its reviewer. */
  noAutoMode?: boolean;
}

// The launch time distinguishes a new agent that later takes the same name. Both devices know these fields.
export function consoleId(spec: Pick<AgentSpec, 'harness' | 'slug' | 'createdAt'>, device?: string): string {
  const key = crypto.createHash('sha256').update(JSON.stringify([spec.harness, spec.slug, spec.createdAt])).digest('hex').slice(0, 32);
  return device ? `${key}@${device}` : key;
}

export const agentsDir = () => path.join(stateDir(), 'agents');
export const agentDir = (harness: Agent, slug: string) => path.join(agentsDir(), `${harness}-${slug}`);
export const specFile = (dir: string) => path.join(dir, 'spec.json');
export const stateFile = (dir: string) => path.join(dir, 'state.json');
export const transcriptFile = (dir: string) => path.join(dir, 'transcript.md');
export const permissionsDir = (dir: string) => path.join(dir, 'permissions');

export function writeSpec(dir: string, spec: AgentSpec): void {
  ensureDir(dir);
  writeJsonAtomic(specFile(dir), spec);
}

export const readSpec = (dir: string) => readJson<AgentSpec>(specFile(dir));
export const readState = (dir: string) => readJson<AgentState>(stateFile(dir));

export function writeState(dir: string, state: AgentState): void {
  ensureDir(dir);
  writeJsonAtomic(stateFile(dir), state);
}

/** The host process is still the one that wrote the state. */
export function hostAlive(state: AgentState | undefined): boolean {
  return !!state && isAlive(state.pid) && (!state.procStart || isSameProcess(state.pid, state.procStart));
}

export interface AgentEntry {
  dir: string;
  spec: AgentSpec;
  state?: AgentState;
}

export const retiredDir = () => path.join(stateDir(), 'retired-agents');
export const runsDir = () => path.join(stateDir(), 'acp-runs');

export function listAgents(): AgentEntry[] {
  return entriesUnder(agentsDir());
}

function entriesUnder(root: string, include?: (state?: AgentState) => boolean): AgentEntry[] {
  let names: string[];
  try {
    names = fs.readdirSync(root);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const dir = path.join(root, name);
    const state = readState(dir);
    // Don't read archived tasks (which can include long prompts) on a live dashboard poll.
    if (include && !include(state)) return [];
    const spec = readSpec(dir);
    return spec ? [{ dir, spec, state }] : [];
  });
}

/**
 * One process snapshot for the whole dashboard, even with many agents. Do not treat a recycled pid,
 * a stale peer record or an arbitrary program speaking to the plugin as an active ACP host.
 */
export function runningEntries(): AgentEntry[] {
  const table = processTable();
  const active = (state?: AgentState) => {
    if (!state || (state.status !== 'ready' && state.status !== 'starting') || !isAlive(state.pid)) return false;
    const start = table.get(state.pid)?.start;
    return !state.procStart || !start || state.procStart === start;
  };
  return [...entriesUnder(agentsDir(), active), ...entriesUnder(runsDir(), active)];
}

/**
 * A send to an agent this session started that has stopped since: why and when, so the caller doesn't just find it
 * gone. Undefined when `name` is no stopped agent of `parentId`.
 */
export function stoppedChildNote(parentId: string, name: string): string | undefined {
  const q = name.trim().replace(/^["'`]|["'`]$/g, '').toLowerCase();
  const entry = listAgents()
    .filter((e) => e.spec.parent.id === parentId && [e.spec.slug, `${e.spec.harness}:${e.spec.slug}`, e.state?.address, e.state?.peerId].some((k) => k?.toLowerCase() === q))
    .sort((a, b) => b.spec.createdAt.localeCompare(a.spec.createdAt))[0];
  if (!entry || hostAlive(entry.state)) return undefined;
  const address = entry.state?.address ?? `${entry.spec.harness}:${entry.spec.slug}`;
  const when = entry.state?.stoppedAt ? ` at ${entry.state.stoppedAt}` : '';
  const why = entry.state?.stopReason ? `: ${entry.state.stopReason}` : '';
  const next =
    (entry.state?.sessionId ?? entry.spec.resume?.sessionId) && !entry.spec.remote
      ? "telepathy's send_message to it resumes it in its saved conversation."
      : 'Start a new agent with start_agent to go on.';
  return `${address} is an agent this session started, and it stopped${when}${why}. Its transcript: ${transcriptFile(entry.dir)}. ${next}`;
}

/** Agents `parentId` started whose host is still running. */
export const liveChildren = (parentId: string) =>
  listAgents().filter((entry) => entry.spec.parent.id === parentId && hostAlive(entry.state));

export interface PermissionRequest {
  id: string;
  label: string;
  at: string;
  /** The shell command, for a request to run one. */
  command?: string;
  /** Command prefixes an answer with `always` allows from now on. */
  prefixes?: string[];
}

export interface PermissionAnswer {
  allow: boolean;
  at: string;
}

/** How long a permission request waits for an answer before it is denied. */
export const permissionWaitMs = () => envDurationMs('TELEPATHY_AGENT_PERMISSION_MS', 10 * 60_000);

/** Request ids as the host makes them. Anything else is refused before it becomes part of a path. */
export const PERMISSION_ID = /^p-[0-9a-z]+-[0-9a-f]{4,16}$/;

export const permissionRequestFile = (dir: string, id: string) => path.join(permissionsDir(dir), `${id}.json`);
export const permissionAnswerFile = (dir: string, id: string) => path.join(permissionsDir(dir), `${id}.answer.json`);
