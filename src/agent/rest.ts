import path from 'node:path';
import type { AcpSession } from '../acp/host.ts';
import { envDurationMs } from '../core/paths.ts';
import { commandLines, processTable } from '../core/proc.ts';

/**
 * An agent between tasks keeps its harness, that harness's MCP servers and their helpers in memory: 500 to 800 MB
 * for a Codex. After a while with nothing to do the host closes that process and stays, registered and reachable as
 * before. The next message, model change or console prompt starts the harness again and loads the saved conversation.
 */

/** How long an agent has nothing to do before its harness rests. `TELEPATHY_AGENT_REST_MS=off` (or 0) never rests. */
export function restAfterMs(env: NodeJS.ProcessEnv = process.env): number {
  if (/^(?:off|never|0+)$/i.test(env.TELEPATHY_AGENT_REST_MS?.trim() ?? '')) return Number.POSITIVE_INFINITY;
  return envDurationMs('TELEPATHY_AGENT_REST_MS', 10 * 60_000, env);
}

export interface RestingSession extends AcpSession {
  resting(): boolean;
  /** Closes the harness and keeps the session. False when a prompt is running or waiting, or it rests already. */
  rest(): Promise<boolean>;
}

/**
 * The same session over the harness processes that carry it, one after the other. `wake` starts the next one with the
 * conversation loaded and its settings applied. When it fails twice, the session has exited: the host reports that,
 * and a later send resumes the agent like any stopped one.
 */
export function restingSession(first: AcpSession, wake: () => Promise<AcpSession>, onWakeFailed: (error: string) => void = () => {}): RestingSession {
  let live: AcpSession | undefined = first;
  let last = first;
  let closing: Promise<unknown> = Promise.resolve();
  let waking: Promise<AcpSession> | undefined;
  let waiting = 0;
  let closed = false;
  let listener: ((update: unknown) => void) | undefined;
  let resolveExited: (code: number) => void = () => {};
  const exited = new Promise<number>((resolve) => {
    resolveExited = resolve;
  });
  const follow = (session: AcpSession) => {
    void session.exited.then((code) => {
      if (live === session) resolveExited(code);
    });
  };
  follow(first);

  const awake = (): Promise<AcpSession> => {
    if (live) return Promise.resolve(live);
    if (closed) return Promise.reject(new Error('agent exited'));
    return (waking ??= (async () => {
      // One process at a time on a saved conversation.
      await closing;
      let session: AcpSession;
      try {
        session = await wake().catch((err) => {
          if (closed) throw err;
          return wake();
        });
      } catch (err) {
        waking = undefined;
        if (!closed) onWakeFailed((err as Error).message);
        closed = true;
        resolveExited(1);
        throw err;
      }
      live = last = session;
      waking = undefined;
      follow(session);
      if (listener) session.onConfigChanged(listener);
      if (closed) session.close();
      return session;
    })());
  };
  /** Runs on the live harness, waking it first. Counted as pending until the harness has it. */
  const through = async <T>(run: (session: AcpSession) => Promise<T>): Promise<T> => {
    if (live) return run(live);
    waiting++;
    let session: AcpSession;
    try {
      session = await awake();
    } finally {
      waiting--;
    }
    return run(session);
  };

  return {
    sessionId: first.sessionId,
    resumed: first.resumed,
    created: first.created,
    canLoad: first.canLoad,
    get child() {
      return last.child;
    },
    exited,
    busy: () => live?.busy() ?? false,
    pending: () => live?.pending() ?? waiting > 0,
    betweenTurns: (job) => through((session) => session.betweenTurns(job)),
    request: (method, params) => through((session) => session.request(method, params)),
    prompt: (...args) => through((session) => session.prompt(...args)).catch(() => false),
    cancelTurn: () => live?.cancelTurn() ?? false,
    releaseStdin: () => live?.releaseStdin(),
    onConfigChanged(next) {
      listener = next;
      live?.onConfigChanged(next);
    },
    finishHistory: () => last.finishHistory(),
    resting: () => !live && !waking && !closed,
    async rest() {
      const session = live;
      if (!session || closed || session.busy() || session.pending()) return false;
      live = undefined;
      session.close();
      await (closing = session.exited.then(() => session.finishHistory()).catch(() => undefined));
      return true;
    },
    close() {
      if (closed) return;
      closed = true;
      if (live) live.close();
      else if (!waking) void closing.then(() => resolveExited(0));
    },
  };
}

interface Proc {
  pid: number;
  ppid: number;
  command: string;
}

/** Everything running under `root`, without it. */
function under(root: number, table: Proc[]): Proc[] {
  const children = new Map<number, Proc[]>();
  for (const proc of table) children.set(proc.ppid, [...(children.get(proc.ppid) ?? []), proc]);
  const out: Proc[] = [];
  const stack = [...(children.get(root) ?? [])];
  for (let proc = stack.pop(); proc; proc = stack.pop()) {
    out.push(proc);
    stack.push(...(children.get(proc.pid) ?? []));
  }
  return out;
}

/**
 * Commands the agent left running, as opposed to what came with its harness (the harness's own processes and the MCP
 * servers it starts). A dev server or a watcher would end with the harness, so the harness doesn't rest while there is
 * one.
 *
 * What runs before the first tool call came with the harness. It is known by command line, because a harness starts the
 * same servers again for a second thread. Helpers next to the harness's own binary count as the harness, whenever they
 * start. Anything else is taken for the agent's work: a wrong guess keeps a harness in memory, never ends a command.
 */
export class StandingProcesses {
  private known = new Set<string>();
  private helpers = new Set<string>();

  /** Before the first tool call. `root` is the process telepathy started. */
  note(root: number, table: Proc[] = snapshot()): void {
    const own = table.find((proc) => proc.pid === root);
    // codex-acp is a script that starts the Codex binary inside its own package.
    const script = own?.command.split(/\s+/).slice(0, 2).map((word) => path.basename(word)).at(-1);
    for (const proc of under(root, table)) {
      this.known.add(proc.command);
      const bin = proc.command.split(/\s+/)[0] ?? '';
      if (proc.ppid === root && script && bin.includes(`/${script}/`)) this.helpers.add(path.dirname(bin));
    }
  }

  /** Command lines the agent started that still run. Undefined when the process list can't be read. */
  left(root: number, table: Proc[] = snapshot()): string[] | undefined {
    if (!table.some((proc) => proc.pid === root)) return undefined;
    return under(root, table)
      .map((proc) => proc.command)
      .filter((command) => !this.known.has(command) && !this.helpers.has(path.dirname(command.split(/\s+/)[0] ?? '')));
  }
}

export function snapshot(): Proc[] {
  const lines = commandLines(0);
  return [...processTable(0).values()].flatMap((info) => {
    const command = lines.get(info.pid);
    // A defunct process is over; ps shows it in brackets or as <defunct>.
    return command && !/^\(.*\)$|<defunct>/.test(command) ? [{ pid: info.pid, ppid: info.ppid, command }] : [];
  });
}

/**
 * Tools whose work goes on inside the harness's own process after a turn, where no process list shows it: Claude's
 * wakeups, schedules and monitors, its own subagents and its workflows. An agent that used one keeps its harness.
 * Claude's adapter names the tool in `_meta` (its title there is a description); others only have the title.
 */
export const actsLater = (call: { title?: string; _meta?: unknown }) => {
  const name = (call._meta as { claudeCode?: { toolName?: unknown } } | undefined)?.claudeCode?.toolName;
  if (typeof name === 'string') return /^(?:ScheduleWakeup|CronCreate|Monitor|Agent|Task|Workflow)$/.test(name);
  return /\b(?:ScheduleWakeup|CronCreate|Monitor)\b/.test(call.title ?? '');
};
