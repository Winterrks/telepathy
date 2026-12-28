import { CODEX_FAILURES, sessionFailure } from './failure.ts';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { Agent } from '../core/agents.ts';
import { harnessProvidesMcp } from '../cli/launch.ts';
import { mcpChildEnv } from '../mcp-env.ts';
import { copilotLogHasMarker } from '../core/confirm.ts';
import { rolloutWatch } from '../core/codex-activity.ts';
import { copilotEventsFile, readSession, sessionPeerId } from '../core/peers.ts';
import { VERSION } from '../core/version.ts';
import { resolveArgvPath } from '../cli/entry.ts';
import { sandboxSpawnBlock } from '../core/sandbox-launch.ts';
import { messageMarker, newMessageId } from '../core/messages.ts';
import { organizeNewSession } from '../history/native.ts';
import { LineRpc } from './rpc.ts';

export interface AcpLaunch {
  agent: Agent;
  bin: string;
  args: string[];
  cwd: string;
  /** Headless peers do not read stdin and do not exit when the pipe closes. */
  headless: boolean;
  resumeSessionId?: string;
  /** Only a detached host with its own creation record may organize a loaded session. */
  ownedResume?: boolean;
  /** Child environment. Defaults to this process's environment. */
  env?: NodeJS.ProcessEnv;
  /** User-visible status lines (session id, permissions). */
  emit: (line: string) => void;
  /** Model text, written as it arrives. Chunks are not forced onto their own lines. */
  stream?: (text: string) => void;
  /** Raw child stderr, for the log file. */
  trace?: (line: string) => void;
  /**
   * No `session/prompt` is in flight. A Copilot turn the hook marked busy is idle again even when
   * `agentStop` did not run.
   */
  onTurnSettled?: () => void;
  /** Every `session/update`, raw, before it is rendered. */
  onSessionUpdate?: (params: unknown) => void;
  /** A turn this host submitted is over: `session/prompt` returned its stop reason, or failed. */
  onTurnEnd?: (result: { stopReason?: string; error?: string }) => void;
  /** Answers each permission request in place of the terminal or the headless default. */
  askPermission?: (params: unknown, label: string) => Promise<boolean>;
  /** False: start it without telepathy's MCP server, as for a permission reviewer (src/agent/reviewer.ts). */
  mcp?: boolean;
  /** Discovery sends no prompts, requests no login and must not strand an unresponsive adapter. */
  probeTimeoutMs?: number;
  /** A probe can use session/options without creating a conversation. */
  optionsOnly?: boolean;
  /** A submitted prompt, including one typed on stdin. */
  onPrompt?: (text: string) => void;
}

export interface AcpSession {
  sessionId: string;
  child: ChildProcess;
  /** True while a `session/prompt` has not finished. */
  busy(): boolean;
  /** Serialize changes between turns, in order with already submitted prompts. */
  betweenTurns(job: () => Promise<void>): Promise<void>;
  pending(): boolean;
  onConfigChanged(listener: (update: unknown) => void): void;
  /**
   * First Ctrl-C during a turn. Sends `session/cancel` and drops a permission prompt that is waiting.
   * Returns false when the turn was already cancelled, or when no turn is running.
   */
  cancelTurn(): boolean;
  /** Stop reading stdin so a dead agent does not wait for Ctrl-D. */
  releaseStdin(): void;
  /** Resolves once the agent has accepted the turn, which may be before the turn finishes. */
  /**
   * `claim` takes the message out of the inbox as the prompt goes out; false means something else (an in-process
   * plugin steering a running turn) took it first, and this prompt is not sent.
   */
  prompt(text: string, stillPending?: () => boolean, withdrawn?: () => boolean, onStart?: () => void, claim?: () => boolean, operator?: boolean): Promise<boolean>;
  /**
   * True when `resumeSessionId` was loaded. False when that load failed or returned a different id,
   * including a Copilot session that was stopped before it ever had a turn.
   */
  resumed: boolean;
  /** The agent said it can load a saved session (`agentCapabilities.loadSession`). */
  canLoad: boolean;
  /** What `session/new` (or `session/load`) returned: modes, models and config options when the agent has them. */
  created: unknown;
  /** One request on this session's connection, such as `session/set_config_option`. */
  request(method: string, params: unknown): Promise<unknown>;
  close(): void;
  exited: Promise<number>;
  /** Flush optional native organization after reporting the actual process exit. */
  finishHistory(): Promise<void>;
}

interface McpServer {
  type: 'stdio';
  name: string;
  command: string;
  args: string[];
  env: { name: string; value: string }[];
}

/**
 * The MCP server block for `session/new`. An empty list leaves the agent's own settings in place.
 * Send it only when initialize advertises stdio. Copilot advertises http and sse and rejects a stdio
 * server here (`--additional-mcp-config` is how that session gets one). Agents that accept stdio are
 * given this list as the server env the protocol asks for. Copilot does not use this list.
 */
export function telepathyMcpServers(agent: Agent, env: NodeJS.ProcessEnv = process.env): McpServer[] {
  if (harnessProvidesMcp(agent)) return [];
  const entry = mcpEntry();
  const args = entry.viaCli ? [entry.file, 'mcp', '--agent', agent] : [entry.file, '--agent', agent];
  return [
    {
      type: 'stdio',
      name: 'telepathy',
      command: process.execPath,
      args,
      env: Object.entries(mcpChildEnv(env)).map(([name, value]) => ({ name, value })),
    },
  ];
}

/**
 * The one auth method the agent runs itself, when there is exactly one: no `type`, or `agent`, and no
 * `terminal-auth` command for the user to run.
 */
export function agentAuthMethod(initialized: unknown): string | undefined {
  const methods = ((initialized ?? {}) as { authMethods?: unknown }).authMethods;
  if (!Array.isArray(methods)) return undefined;
  const own = methods.filter((raw) => {
    const m = (raw ?? {}) as { id?: unknown; type?: unknown; _meta?: Record<string, unknown> };
    return typeof m.id === 'string' && (m.type === undefined || m.type === 'agent') && !m._meta?.['terminal-auth'];
  }) as { id: string }[];
  return own.length === 1 ? own[0].id : undefined;
}

/** True when initialize's `mcpCapabilities` lists stdio (or Copilot's synonym `local`). */
export function advertisesStdioMcp(result: unknown): boolean {
  const root = (result ?? {}) as { agentCapabilities?: unknown; mcpCapabilities?: unknown };
  const agentCaps = (root.agentCapabilities ?? {}) as { mcpCapabilities?: unknown };
  const raw = agentCaps.mcpCapabilities ?? root.mcpCapabilities;
  if (Array.isArray(raw)) return raw.some((item) => item === 'stdio' || item === 'local');
  if (!raw || typeof raw !== 'object') return false;
  const flags = raw as { stdio?: unknown; local?: unknown };
  return flags.stdio === true || flags.local === true;
}

interface CliMcp {
  args: string[];
  cleanup: () => void;
}

/**
 * Copilot ACP rejects stdio servers passed on `session/new`. `--additional-mcp-config @file` adds the
 * same local server the plugin manifest uses, for this process only. A copy under `installed-plugins`
 * already starts that server.
 */
function copilotCliMcp(agent: Agent, env: NodeJS.ProcessEnv): CliMcp | undefined {
  if (agent !== 'copilot' || harnessProvidesMcp(agent)) return undefined;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telepathy-mcp-'));
  const file = path.join(dir, 'mcp.json');
  const entry = mcpEntry();
  const args = entry.viaCli ? [entry.file, 'mcp', '--agent', agent] : [entry.file, '--agent', agent];
  // The allowlist keeps tokens out of this temp file. Copilot 1.0.105 still passes its own full
  // environment to the spawned server. The file does not restrict that process's environment.
  const serverEnv = mcpChildEnv(env);
  fs.writeFileSync(
    file,
    JSON.stringify({
      mcpServers: {
        telepathy: { type: 'local', command: process.execPath, args, tools: ['*'], env: serverEnv },
      },
    }),
  );
  fs.chmodSync(file, 0o600);
  return {
    args: ['--additional-mcp-config', `@${file}`],
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

function insertBeforeDoubleDash(args: string[], extra: string[]): string[] {
  if (!extra.length) return args;
  const end = args.indexOf('--');
  if (end < 0) return [...args, ...extra];
  return [...args.slice(0, end), ...extra, ...args.slice(end)];
}

/** `viaCli` means the file is the `telepathy` command, so the server is `telepathy mcp`. */
function mcpEntry(): { file: string; viaCli: boolean } {
  const override = process.env.TELEPATHY_MCP_ENTRY;
  if (override) return { file: override, viaCli: !override.endsWith('server.mjs') };
  const argv1 = process.argv[1];
  const resolved = argv1 ? resolveArgvPath(argv1) : '';
  if (resolved && /(?:^|[/\\])(?:telepathy|cli)\.(?:mjs|ts|js)$/.test(resolved)) return { file: path.resolve(resolved), viaCli: true };
  const beside = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../plugin/dist/server.mjs');
  if (fs.existsSync(beside)) return { file: beside, viaCli: false };
  return { file: path.resolve(resolved || argv1 || 'telepathy'), viaCli: true };
}

function textOf(params: unknown): string {
  const root = (params ?? {}) as { update?: unknown; content?: unknown; text?: unknown; message?: { content?: unknown } };
  const update = (root.update ?? root) as { content?: unknown; text?: unknown; message?: { content?: unknown } };
  const content = update.content ?? update.message?.content ?? root.content;
  if (typeof content === 'string') return content;
  if (typeof update.text === 'string') return update.text;
  if (content && typeof content === 'object' && 'text' in content && typeof (content as { text?: unknown }).text === 'string') {
    return (content as { text: string }).text;
  }
  if (Array.isArray(content)) {
    return content
      .map((block) => (block && typeof block === 'object' && 'text' in block ? String((block as { text?: unknown }).text ?? '') : ''))
      .filter(Boolean)
      .join('');
  }
  return '';
}

/**
 * Any `session/update` for this prompt's turn is delivery, including a turn that starts with a tool call.
 * Text-only updates missed those turns, and the 110s confirm then cancelled a prompt the agent already had.
 * Copilot is the exception: a marker prompt is accepted only when the update echoes that marker.
 */
function relevantUpdate(_params: unknown): boolean {
  return true;
}

const PROMPT_MARKER = /telepathy-id:(m-[0-9a-z]+-[0-9a-f]+)/;

function promptMarker(text: string): string | undefined {
  const match = PROMPT_MARKER.exec(text);
  return match ? `telepathy-id:${match[1]}` : undefined;
}

/** codex-acp's initialize answers `_meta.steering.supported` when it takes `_session/steering`. */
function advertisesSteering(result: unknown): boolean {
  const meta = (result as { _meta?: { steering?: { supported?: unknown } } } | undefined)?._meta;
  return meta?.steering?.supported === true;
}

/**
 * Copilot has the injected prompt when a `user.message` event carries its marker, or a `hook.start`
 * whose `data.hookType` is `userPromptSubmitted`.
 * sessionStart writes the same text as `initialPrompt` before that event exists.
 */
function copilotEventsHaveMarker(sessionId: string, marker: string): boolean {
  const files = new Set<string>([copilotEventsFile(sessionId)]);
  const recorded = readSession(sessionPeerId('copilot', 0, sessionId))?.transcriptPath;
  if (recorded && !recorded.includes('${')) files.add(recorded);
  for (const file of files) {
    if (copilotLogHasMarker(file, marker)) return true;
  }
  return false;
}

/**
 * Copilot does not save a session that never had a turn. A `--name` restart then starts a new one;
 * say so instead of looking like the old session came back.
 */
export function noteMissedCopilotResume(
  agent: Agent,
  requested: string | undefined,
  session: { resumed: boolean; sessionId: string },
): void {
  if (agent !== 'copilot' || !requested || session.resumed) return;
  process.stderr.write(
    `telepathy: Copilot did not resume ${requested} (it does not save a session that never had a turn). Started a new session ${session.sessionId}.\n`,
  );
}

function summarize(value: unknown): string {
  if (value == null) return '';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  const one = text.replace(/\s+/g, ' ').trim();
  if (!one) return '';
  return one.length > 80 ? `${one.slice(0, 77)}...` : one;
}

/** Tool name plus a short input, so the prompt is not just "permission requested". */
export function describePermission(params: unknown): string {
  const body = (params ?? {}) as {
    toolCall?: { title?: unknown; kind?: unknown; toolCallId?: unknown; rawInput?: unknown; input?: unknown };
    title?: unknown;
  };
  const tool = body.toolCall ?? {};
  const name =
    (typeof tool.title === 'string' && tool.title) ||
    (typeof tool.kind === 'string' && tool.kind) ||
    (typeof body.title === 'string' && body.title) ||
    (typeof tool.toolCallId === 'string' && tool.toolCallId) ||
    'tool';
  const input = summarize(tool.rawInput ?? tool.input);
  return input ? `${name} (${input})` : name;
}

/**
 * The option that allows this one call. Adapters may list "Always Allow" first, and a one-off yes must not become a
 * standing permission, so `allow_once` wins and a name that says "always" is the last resort.
 */
function allowOption(params: unknown): string {
  const options = ((params ?? {}) as { options?: { optionId?: string; kind?: string; name?: string }[] }).options ?? [];
  const says = (option: { optionId?: string; name?: string }, re: RegExp) => re.test(option.name ?? '') || re.test(option.optionId ?? '');
  const match =
    options.find((option) => option.kind === 'allow_once') ??
    options.find((option) => !option.kind?.startsWith('reject') && says(option, /allow/i) && !says(option, /always/i)) ??
    options.find((option) => option.kind === 'allow_always');
  return match?.optionId ?? options[0]?.optionId ?? 'allow';
}

function sessionIdOf(result: unknown): string | undefined {
  const body = result as { sessionId?: unknown; id?: unknown; session?: { id?: unknown; sessionId?: unknown } };
  const id = body?.sessionId ?? body?.session?.sessionId ?? body?.session?.id ?? body?.id;
  return typeof id === 'string' && id ? id : undefined;
}

const AUTH_FAILURE = /not logged in|login required|authentication (?:failed|required)|please run \S+ login|unauthorized|invalid api key|credentials? (?:not found|missing|expired)/i;

/**
 * Spawns an ACP agent and speaks initialize / session/new|load / session/prompt.
 * A prompt counts as accepted on the RPC result, on any `session/update` after the request
 * (including tool calls), or on `session/request_permission`.
 * A Copilot prompt that carries `telepathy-id:` is accepted only when an update echoes that marker,
 * when Copilot's `events.jsonl` contains it, or on `session/request_permission`. The RPC result
 * alone is not enough, and the wait stays inside the sender's confirm budget: a withdraw ends it.
 * `stillPending` is checked again immediately before `session/prompt`. A send that `fail()` already withdrew
 * is not submitted. A prompt already on the wire is cancelled only when `withdrawn` says the sender
 * recalled it. Copilot's userPromptSubmitted hook claims the inbox copy of a prompt this host just
 * injected; that copy is no longer pending, and cancelling it drops the turn.
 */
export function startAcpSession(options: AcpLaunch & { optionsOnly: true }): Promise<Pick<AcpSession, 'created' | 'close'>>;
export function startAcpSession(options: AcpLaunch): Promise<AcpSession>;
export async function startAcpSession(options: AcpLaunch): Promise<AcpSession | Pick<AcpSession, 'created' | 'close'>> {
  // A test must never start the machine's real agent: an adapter like codex-acp would start a real sign-in.
  const blocked = sandboxSpawnBlock(options.bin, options.env ?? process.env);
  if (blocked) throw new Error(blocked);
  const mcpEnv = options.env ?? process.env;
  const cliMcp = options.mcp === false ? undefined : copilotCliMcp(options.agent, mcpEnv);
  // A new process group so Ctrl-C reaches this host, which sends session/cancel, and not the adapter.
  const child = spawn(options.bin, insertBeforeDoubleDash(options.args, cliMcp?.args ?? []), {
    cwd: options.cwd,
    env: options.env ?? process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  });
  const stopChild = (signal: NodeJS.Signals) => {
    const pid = child.pid;
    if (pid && process.platform !== 'win32') {
      try {
        process.kill(-pid, signal);
        return;
      } catch {
        // The process group is already gone. Fall through to the child handle.
      }
    }
    if (child.exitCode === null && !child.killed) child.kill(signal);
  };
  const probeTimer = options.probeTimeoutMs
    ? setTimeout(() => stopChild('SIGKILL'), options.probeTimeoutMs).unref()
    : undefined;
  child.stdin?.on('error', () => {}); // an adapter can close stdin as it exits
  let stderrTail = '';
  let sessionReady = false;
  let failure: number | undefined;
  let authReported = false;
  const noteStderr = (text: string) => {
    options.trace?.(text);
    stderrTail = (stderrTail + text).slice(-4000);
    if (!AUTH_FAILURE.test(stderrTail)) return;
    failure = 1;
    if (sessionReady && !authReported) {
      authReported = true;
      options.emit(authMessage(options.bin, stderrTail));
    }
    stopChild('SIGTERM');
  };
  child.stderr?.on('data', (chunk: Buffer) => noteStderr(chunk.toString()));
  let userStop = false;
  const exited = new Promise<number>((resolve) => {
    child.on('error', () => {
      cliMcp?.cleanup();
      resolve(failure ?? 127);
    });
    child.on('exit', (code, signal) => {
      if (failure !== undefined) resolve(failure);
      else if (userStop) resolve(0);
      else resolve(signal ? 1 : (code ?? 1));
    });
  });

  if (probeTimer) void exited.then(() => clearTimeout(probeTimer));

  let ask: ((line: string) => void) | undefined;
  /** Drop a permission question so the next typed line is a prompt, not the answer to a dead one. */
  const clearAsk = () => {
    const pending = ask;
    ask = undefined;
    pending?.('');
  };

  const permission = async (params: unknown): Promise<boolean> => {
    const label = describePermission(params);
    if (options.askPermission) return options.askPermission(params, label);
    if (process.env.TELEPATHY_HEADLESS_APPROVE === '1' && (options.headless || !process.stdin.isTTY)) {
      options.emit(`allowed ${label}: TELEPATHY_HEADLESS_APPROVE=1 allows every permission.`);
      return true;
    }
    if (options.headless || !process.stdin.isTTY) {
      if (!options.headless && !process.stdin.isTTY) {
        options.emit(`permission requested: ${label}. Reply y or n.`);
        const line = await new Promise<string>((resolve) => {
          ask = resolve;
        });
        ask = undefined;
        return /^y(es)?$/i.test(line.trim());
      }
      options.emit(`permission rejected (${label}). Set TELEPATHY_HEADLESS_APPROVE=1 to allow every permission.`);
      return false;
    }
    options.emit(`permission requested: ${label}. Reply y or n.`);
    const line = await new Promise<string>((resolve) => {
      ask = resolve;
    });
    ask = undefined;
    return /^y(es)?$/i.test(line.trim());
  };

  let endedWithNl = true;
  const writeText = (text: string) => {
    if (!text) return;
    if (options.stream) options.stream(text);
    else options.emit(text);
    endedWithNl = text.endsWith('\n');
  };
  const endText = () => {
    if (endedWithNl) return;
    writeText('\n');
  };

  let lastUpdate: { kind: string; messageId?: string } | undefined;
  const updateIdentity = (params: unknown): { kind: string; messageId?: string } => {
    const root = (params ?? {}) as { update?: unknown };
    const update = (root.update ?? root) as { sessionUpdate?: unknown; messageId?: unknown };
    return {
      kind: typeof update.sessionUpdate === 'string' ? update.sessionUpdate : 'text',
      messageId: typeof update.messageId === 'string' ? update.messageId : undefined,
    };
  };

  let acceptDelivery: (() => void) | undefined;
  let onUpdate: (params: unknown) => void = (params) => {
    const text = textOf(params);
    const identity = updateIdentity(params);
    const newMessage =
      !!lastUpdate &&
      !!text &&
      (lastUpdate.kind !== identity.kind ||
        (!!identity.messageId && !!lastUpdate.messageId && identity.messageId !== lastUpdate.messageId));
    if (newMessage && !endedWithNl) writeText('\n');
    if (text) lastUpdate = identity;
    writeText(text);
  };

  let history: ReturnType<typeof organizeNewSession>;
  let configListener: ((update: unknown) => void) | undefined;
  let latestConfig: unknown;
  const rpc = new LineRpc(
    child,
    async (method, params, id) => {
      if (method !== 'session/request_permission') {
        rpc.fail(id, `telepathy does not handle ${method}`);
        return;
      }
      acceptDelivery?.();
      const allow = await permission(params);
      clearAsk();
      if (!allow) {
        rpc.respond(id, { outcome: { outcome: 'cancelled' } });
        return;
      }
      rpc.respond(id, { outcome: { outcome: 'selected', optionId: allowOption(params) } });
    },
    (method, params) => {
      if (method === 'session/update') {
        const update = (params as { update?: { sessionUpdate?: string } })?.update;
        if (update?.sessionUpdate === 'config_option_update') {
          if (configListener) configListener(update);
          else latestConfig = update;
          return; // configuration changes cannot confirm prompt delivery
        }
        if (update?.sessionUpdate === 'agent_message_chunk' || update?.sessionUpdate === 'tool_call') history?.activity();
        options.onSessionUpdate?.(params);
        onUpdate(params);
      }
    },
  );

  let activeTurns = 0;
  let cancelledThisTurn = false;
  let rl: readline.Interface | undefined;
  const releaseStdin = () => {
    // A headless adapter (for instance list_options in a stdio MCP server) never owned the caller's stdin.
    if (options.headless) return;
    const current = rl;
    rl = undefined;
    current?.close();
    // Closing readline from its own `line` callback does not drop stdin's ref. The host would
    // stay up after the agent exits for as long as the caller's pipe stays open.
    setImmediate(() => {
      if (process.stdin.destroyed) return;
      process.stdin.pause();
      // A detached host's stdin can be /dev/null, a stream with no unref.
      if (typeof (process.stdin as { unref?: unknown }).unref === 'function') process.stdin.unref();
    });
  };
  child.on('exit', () => {
    releaseStdin();
    cliMcp?.cleanup();
  });

  let session: AcpSession | undefined;
  const cancelTurn = (): boolean => {
    clearAsk();
    if (activeTurns === 0 || cancelledThisTurn || !sessionReady) return false;
    cancelledThisTurn = true;
    rpc.notify('session/cancel', { sessionId: session?.sessionId });
    return true;
  };
  let handlingSigint = false;
  const onSigint = () => {
    if (handlingSigint) return;
    handlingSigint = true;
    try {
      if (!cancelTurn()) {
        userStop = true;
        stopChild('SIGTERM');
        releaseStdin();
      }
    } finally {
      handlingSigint = false;
    }
  };

  if (!options.headless) {
    rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      const text = line.trim();
      // The host owns these. An idle Ctrl-C stops the child; so do /exit and /quit, without sending them.
      if (/^\/(?:exit|quit)$/i.test(text)) {
        clearAsk();
        userStop = true;
        stopChild('SIGTERM');
        releaseStdin();
        return;
      }
      if (ask) {
        const answer = ask;
        ask = undefined;
        answer(line);
        return;
      }
      if (text && session) void session.prompt(text);
    });
    rl.on('close', () => session?.close());
    rl.on('SIGINT', onSigint);
    process.on('SIGINT', onSigint);
  }

  try {
    if (failure !== undefined) {
      stopChild('SIGTERM');
      throw new Error(authMessage(options.bin, stderrTail));
    }
    const initialized = await rpc.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, ...(options.agent === 'codex' ? CODEX_FAILURES : {}) },
      clientInfo: { name: 'telepathy', version: VERSION },
    });
    if (failure !== undefined) throw new Error(authMessage(options.bin, stderrTail));

    const caps = (initialized as { agentCapabilities?: { sessionCapabilities?: { options?: unknown } } })?.agentCapabilities?.sessionCapabilities;
    if (options.optionsOnly && caps?.options) {
      // The ACP operation advertises the same configOptions as session/new, with no persisted session.
      const offer = await rpc.request('session/options', { cwd: options.cwd });
      return { created: offer, close: () => stopChild('SIGTERM') };
    }
    const stdioOk = advertisesStdioMcp(initialized);
    // Copilot's server is on the command line. Other agents get it on session/new only when they
    // advertise stdio. Otherwise the session still starts, without telepathy's tools.
    const mcpServers =
      options.mcp === false || harnessProvidesMcp(options.agent) || cliMcp || !stdioOk ? [] : telepathyMcpServers(options.agent, mcpEnv);
    if (options.mcp !== false && !harnessProvidesMcp(options.agent) && !cliMcp && !stdioOk) {
      options.emit(
        `${options.bin} does not accept stdio MCP servers, and telepathy has no command-line way to add one. This session has no telepathy tools.`,
      );
    }
    let sessionId = options.resumeSessionId;
    let resumed = false;
    let created: unknown;
    if (sessionId) {
      const wanted = sessionId;
      try {
        const loaded = await rpc.request('session/load', { sessionId, cwd: options.cwd, mcpServers });
        created = loaded;
        sessionId = sessionIdOf(loaded) ?? wanted;
        resumed = sessionId === wanted;
      } catch {
        sessionId = undefined;
        resumed = false;
      }
    }
    if (!sessionId) {
      const create = () => rpc.request('session/new', {
        cwd: options.cwd, mcpServers,
        // A Claude reviewer or probe is never resumed. Keep it out of the user's project history.
        ...(options.agent === 'claude' && options.mcp === false ? { _meta: { claudeCode: { options: { persistSession: false } } } } : {}),
      });
      try {
        created = await create();
      } catch (err) {
        // Grok asks the client to authenticate before a session. Its one method reuses the CLI's own login.
        // A terminal method (run `copilot login`, `kimi login`) is the user's to run, so it is never called here.
        const method = agentAuthMethod(initialized);
        if (options.probeTimeoutMs || !method || !/auth/i.test((err as Error).message)) throw err;
        await Promise.race([
          rpc.request('authenticate', { methodId: method }),
          new Promise((_, reject) =>
            setTimeout(
              () => reject(new Error(`is not signed in: its sign-in (${method}) did not finish within 30s. Sign in with its own CLI first (for Grok, \`grok login\`)`)),
              30_000,
            ).unref(),
          ),
        ]);
        created = await create();
      }
      sessionId = sessionIdOf(created);
    }
    if (!sessionId) {
      stopChild('SIGTERM');
      throw new Error(`${options.bin} did not return a session id`);
    }
    if ((!resumed || options.ownedResume) && !(options.agent === 'claude' && options.mcp === false)) {
      history = organizeNewSession({ harness: options.agent, cwd: options.cwd, sessionId }, options.trace);
    }
    sessionReady = true;
    options.emit(`session ${sessionId}`);

    let tail: Promise<void> = Promise.resolve();
    let pending = 0;
    const schedule = (work: () => Promise<void>) => {
      pending++;
      const job = tail.then(work);
      const done = () => { pending--; };
      tail = job.then(done, done);
      return job;
    };
    // codex-acp takes a message into the running turn (`_session/steering`). Only Codex's own log proves it got
    // there (a steer can be dropped when the turn ends first), so only Codex is steered.
    const steering = advertisesSteering(initialized) && options.agent === 'codex';
    const codexHome = (options.env ?? process.env).CODEX_HOME || path.join(os.homedir(), '.codex');
    const landing = () => (steering ? rolloutWatch(codexHome, sessionId as string) : undefined);
    session = {
      sessionId,
      child,
      resumed,
      canLoad: (initialized as { agentCapabilities?: { loadSession?: unknown } } | undefined)?.agentCapabilities?.loadSession === true,
      created,
      request: (method, params) => rpc.request(method, params, method.startsWith('session/set_') ? 12_000 : undefined),
      pending: () => pending > 0,
      betweenTurns: schedule,
      onConfigChanged(listener) {
        configListener = listener;
        if (latestConfig) listener(latestConfig);
        latestConfig = undefined;
      },
      busy: () => activeTurns > 0,
      cancelTurn,
      releaseStdin,
      prompt(text: string, stillPending: () => boolean = () => true, withdrawn?: () => boolean, onStart?: () => void, claim?: () => boolean, operator = false): Promise<boolean> {
        // Callers that only know "still in the inbox" keep the old cancel. The inbox pump passes
        // `withdrawn` so a hook claim is not treated as a recall.
        const recalled = withdrawn ?? (() => !stillPending());
        // A message this prompt already took out of the inbox (to steer it) is pending until it is withdrawn.
        let pendingNow = stillPending;
        let claimNow = claim;
        // Copilot logs the user message in events.jsonl after the first session/update. An update
        // that does not echo this marker is not proof the prompt is in the session.
        const marker = options.agent === 'copilot' && !operator ? promptMarker(text) : undefined;
        const eventsProven = () => !!marker && copilotEventsHaveMarker(sessionId, marker);
        let resolveAccepted: (ok: boolean) => void = () => {};
        const accepted = new Promise<boolean>((resolve) => {
          resolveAccepted = resolve;
        });
        let settled = false;
        let started = false;
        const noteStart = () => {
          if (started) return;
          started = true;
          options.onPrompt?.(text);
          onStart?.();
        };
        let queueWatch: ReturnType<typeof setInterval> | undefined;
        const finish = (ok: boolean) => {
          if (settled) return;
          settled = true;
          if (queueWatch) {
            clearInterval(queueWatch);
            queueWatch = undefined;
          }
          resolveAccepted(ok);
        };
        // While waiting behind a running turn, a hook or in-process plugin (such as OpenCode 2's `steer`) may
        // claim the message mid-turn, or the sender may withdraw it. Release the inbox pump right away instead
        // of holding it until the running turn finishes.
        const enqueue = () => {
          queueWatch = setInterval(() => {
            if (settled) return;
            if (recalled()) {
              finish(false);
            } else if (!pendingNow()) {
              noteStart();
              finish(false);
            }
          }, 25);
          queueWatch.unref?.();
          void schedule(async () => {
            if (queueWatch) {
              clearInterval(queueWatch);
              queueWatch = undefined;
            }
            activeTurns += 1;
            cancelledThisTurn = false;
            const previous = onUpdate;
            let sent = false;
            let cancelSent = false;
            let turnResult: { stopReason?: string; error?: string } | undefined;
            const cancel = () => {
              if (cancelSent || !sent || settled) return;
              cancelSent = true;
              clearAsk();
              rpc.notify('session/cancel', { sessionId });
            };
            const watch = setInterval(() => {
              if (settled || !sent) return;
              if (recalled()) cancel();
              else if (eventsProven()) finish(true);
            }, 25);
            try {
              if (!pendingNow() || recalled()) {
                if (!recalled() && !pendingNow()) noteStart();
                finish(false);
                return;
              }
              onUpdate = (params) => {
                previous(params);
                if (recalled()) return;
                if (marker) {
                  if (textOf(params).includes(marker) || eventsProven()) finish(true);
                  return;
                }
                if (relevantUpdate(params)) finish(true);
              };
              acceptDelivery = () => {
                if (!recalled()) finish(true);
              };
              sent = true;
              if (!pendingNow() || recalled()) {
                if (!recalled() && !pendingNow()) noteStart();
                finish(false);
                return;
              }
              // Out of the inbox before the prompt goes, so an in-process plugin (OpenCode 2's `steer`) can't also
              // deliver it, or take it and start the turn outside this prompt, where its tool calls go unseen.
              if (claimNow && !claimNow()) {
                if (!recalled()) noteStart();
                finish(false);
                return;
              }
              noteStart();
              const outcome = (await rpc.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] })) as { stopReason?: unknown } | undefined;
              const failed = sessionFailure(outcome);
              turnResult = failed?.severity === 'error'
                ? { error: failed.text }
                : { stopReason: typeof outcome?.stopReason === 'string' ? outcome.stopReason : undefined };
              if (recalled()) {
                cancel();
                finish(false);
              } else if (!marker || eventsProven()) {
                finish(true);
              } else {
                // The turn returned without an echo. Copilot may still flush events.jsonl.
                // Stop when the marker appears or the sender withdraws the copy (the confirm abort).
                while (!settled && !recalled()) {
                  if (child.exitCode !== null || child.signalCode) break;
                  if (eventsProven()) {
                    finish(true);
                    break;
                  }
                  await new Promise((resolve) => setTimeout(resolve, 25));
                }
                if (!settled) {
                  if (recalled()) cancel();
                  finish(false);
                }
              }
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              const closed = message === 'agent exited' || message === 'agent stdin is closed';
              if (sent) turnResult = { error: message };
              if (!closed) {
                const auth = AUTH_FAILURE.test(message) || AUTH_FAILURE.test(stderrTail);
                options.emit(auth ? authMessage(options.bin, stderrTail || message) : message);
                if (auth) {
                  failure = 1;
                  stopChild('SIGTERM');
                }
              }
              finish(false);
            } finally {
              clearInterval(watch);
              onUpdate = previous;
              acceptDelivery = undefined;
              activeTurns = Math.max(0, activeTurns - 1);
              if (activeTurns === 0) options.onTurnSettled?.();
              clearAsk();
              endText();
              if (sent && turnResult) {
                history?.end();
                options.onTurnEnd?.(turnResult);
              }
            }
          });
        };

        const steerMarker = operator ? messageMarker(newMessageId()) : promptMarker(text);
        if (!steering || activeTurns === 0 || !steerMarker || (operator && pending > 1)) {
          enqueue();
          return accepted;
        }
        // A turn is running: steer the message into it rather than wait behind it, which can outlast the sender's
        // wait. It counts once Codex's log has it; otherwise it goes as the next prompt, like any other.
        void (async () => {
          if (recalled()) return finish(false);
          if (!stillPending()) {
            noteStart();
            return finish(false);
          }
          const landed = landing();
          if (!landed) return enqueue();
          if (claim && !claim()) {
            if (!recalled()) noteStart();
            return finish(false);
          }
          if (claim) {
            pendingNow = () => !recalled();
            claimNow = undefined;
          }
          let turnOver = false;
          void tail.then(() => {
            turnOver = true;
          });
          let outcome: unknown;
          try {
            const result = (await rpc.request('_session/steering', {
              sessionId,
              prompt: [{ type: 'text', text: operator ? `${text}\n\n${steerMarker}` : text }],
              _meta: { steering: { idleBehavior: 'promptRequired' } },
            })) as { outcome?: unknown } | undefined;
            outcome = result?.outcome;
          } catch {
            // not steered; it goes as a prompt
          }
          if (outcome === 'injected') {
            while (!landed(steerMarker) && !turnOver && !recalled() && child.exitCode === null) {
              await new Promise((resolve) => setTimeout(resolve, 100));
            }
            if (landed(steerMarker)) {
              noteStart();
              return finish(true);
            }
            if (recalled()) return finish(false);
          }
          enqueue();
        })();
        return accepted;
      },
      close() {
        stopChild('SIGTERM');
        releaseStdin();
      },
      exited,
      finishHistory: async () => { await history?.flush(); },
    };
    return session;
  } catch (err) {
    if (!options.headless) process.off('SIGINT', onSigint);
    releaseStdin();
    stopChild('SIGTERM');
    const message = err instanceof Error ? err.message : String(err);
    const detail = stderrTail.trim().split('\n').filter(Boolean).at(-1);
    if (detail && !message.includes(detail)) throw new Error(`${message}: ${detail}`);
    throw err;
  }
}

function authMessage(bin: string, stderrTail: string): string {
  const detail = stderrTail.trim().split('\n').filter(Boolean).at(-1);
  return detail ? `${bin} failed to authenticate: ${detail}` : `${bin} failed to authenticate`;
}
