import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { startAcpSession, type AcpSession } from '../acp/host.ts';
import { acpArgs, harnessByAgent, resolvedAcpBin } from '../cli/harnesses.ts';
import { launchEnv, pluginInstalled } from '../cli/launch.ts';
import { type Agent, agentLabel, SESSION_MARKERS } from '../core/agents.ts';
import { deliverLocal } from '../core/deliver.ts';
import { sendRemote } from '../bridge/remote.ts';
import { isOnline, knownDevices } from '../bridge/state.ts';
import { formatAsUserTurn, type Message, newMessageId, type Party, pendingMessages } from '../core/messages.ts';
import { ensureDir, envDurationMs, peerDir, readJson, writeJsonAtomic } from '../core/paths.ts';
import { focusSessionOwner, isPeerAlive, notePeerExit, readPeer } from '../core/peers.ts';
import { isStillSameProcess, procStart } from '../core/proc.ts';
import { removeCleanWorktree } from './worktree.ts';
import { writeStatus } from '../core/status.ts';
import { claimPluginSession, clearHosted, holdPluginSession, registerHostedPeer, startInboxPump, writeHeadlessRecord, writeHosted } from '../headless/peer.ts';
import { SessionSettings } from './configure.ts';
import { maintainOnUse } from '../history/maintenance.ts';
import { serveControls } from '../acp/controls.ts';
import { allowedBy, readPolicy, requestInfo, suggestPrefixes } from './policy.ts';
import { actsLater, restAfterMs, type RestingSession, restingSession, StandingProcesses } from './rest.ts';
import { createReviewer, type Reviewer } from './reviewer.ts';
import { forgetLostTasks, limitNotice, offerEvent, takeBack, type TaskEvent, taskFollow, taskPickupMs } from './task.ts';
import {
  type AgentSpec,
  type AgentState,
  type PermissionAnswer,
  permissionAnswerFile,
  permissionRequestFile,
  permissionsDir,
  permissionWaitMs,
  readSpec,
  transcriptFile,
  writeState,
  writeSpec,
} from './spec.ts';
import { keepWebRunning } from '../web/runtime.ts';


/**
 * How long the agent outlives its parent session. A Claude Code session's agents end with it, like its own
 * subagents; a short grace rides over a moment the session's process is not found. Other parents get longer.
 */
const orphanMs = (parent: Agent) => envDurationMs('TELEPATHY_AGENT_ORPHAN_MS', parent === 'claude' ? 15_000 : 10 * 60_000);
const span = (ms: number) => {
  const [n, unit] = ms < 120_000 ? [Math.round(ms / 1000), 'second'] : [Math.round(ms / 60_000), 'minute'];
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
};

const now = () => new Date().toLocaleTimeString();

/** How long an agent whose parent is on another device waits for that device to be reachable again. */
const unreachableMs = () => envDurationMs('TELEPATHY_AGENT_UNREACHABLE_MS', 10 * 60_000);

/** True while the parent session runs, false once it is gone, undefined when its device can't be reached to tell. */
function parentPresent(spec: AgentSpec): boolean | undefined {
  if (!spec.remote) {
    if (isPeerAlive(readPeer(spec.parent.id))) return true;
    // The registry can miss a session for a moment (a hook rewriting its files, a re-login); its process can't.
    const own = spec.parentProcess;
    return !!own && isStillSameProcess(own.pid, own.procStart);
  }
  const { device: id, parentId } = spec.remote;
  const device = knownDevices().find((d) => d.id === id);
  if (!device || !isOnline(device)) return undefined;
  return device.peers.some((peer) => peer.id === parentId);
}

/**
 * codex-acp carries its own copy of Codex, which can be older than the codex CLI: a config.toml the CLI reads can
 * stop that copy at start (an `[agents]` table it doesn't know). Say so, rather than only Codex's parse error.
 */
export function explainStartError(harness: Agent, bin: string, message: string): string {
  if (harness !== 'codex' || !/error loading config/i.test(message)) return message;
  return (
    `${message.replace(/\.?\s*$/, '')}. This ${path.basename(bin)} runs a Codex older than your codex CLI, which can't read a setting ` +
    'the CLI does: Zed\'s retired adapter does. `telepathy update` replaces it, or run ' +
    '`npm uninstall -g @zed-industries/codex-acp && npm install -g @agentclientprotocol/codex-acp`.'
  );
}

/** The process `start_agent` spawns: one harness session in ACP mode, until it is stopped or its parent is gone. */
/** A result the parent missed is sent again this many times, this far apart. */
const RESULT_RETRIES = 3;
const resultRetryMs = () => envDurationMs('TELEPATHY_AGENT_RESULT_RETRY_MS', 60_000);

export async function runAgent(dir: string): Promise<number> {
  const spec = readSpec(dir);
  if (!spec) return 1;
  for (const name of SESSION_MARKERS) delete process.env[name];

  const state: AgentState = { status: 'starting', pid: process.pid, procStart: procStart(process.pid) };
  const save = () => writeState(dir, state);
  const fail = (error: string) => {
    // A start that failed leaves nothing behind: a clean worktree would block the same name next time.
    if (spec.worktree) state.worktreeKept = !removeCleanWorktree(spec);
    state.status = 'failed';
    state.error = error;
    save();
    return 1;
  };
  save();

  const harness = harnessByAgent(spec.harness);
  const bin = harness?.acp ? resolvedAcpBin(harness.acp) : undefined;
  if (!harness?.acp || !bin) return fail(`${spec.harness} has no ACP launcher on PATH`);

  keepWebRunning();
  const transcript = transcriptFile(dir);
  const out = fs.createWriteStream(transcript, { flags: 'a' });
  const write = (text: string) => out.write(text);
  const log = fs.createWriteStream(path.join(dir, 'host.log'), { flags: 'a' });
  const label = agentLabel(spec.harness);
  const standalone = spec.origin === 'cli';
  const notes: string[] = [];

  // The last unbroken run of agent text in a turn is its final message. A tool call or a thought ends a run.
  let segment = '';
  let segmentOpen = false;
  /** When it last did anything, and what decides whether its harness may rest (src/agent/rest.ts). */
  let lastActive = Date.now();
  let hadTurn = false;
  let toolsUsed = false;
  let keepsHarness = false;
  let standing = new StandingProcesses();
  /** Resuming: the harness replays the saved conversation while it loads, which is neither transcript nor report. */
  const resuming = spec.resume?.sessionId;
  let replaying = !!resuming;
  const onSessionUpdate = (params: unknown) => {
    if (replaying) return;
    lastActive = Date.now();
    const update = (((params ?? {}) as { update?: unknown }).update ?? params) as {
      sessionUpdate?: string;
      content?: { type?: string; text?: string };
      title?: string;
      kind?: string;
      status?: string;
      toolCallId?: string;
      _meta?: unknown;
    };
    if (update.sessionUpdate === 'agent_message_chunk') {
      const text = update.content?.type === 'text' || typeof update.content?.text === 'string' ? (update.content?.text ?? '') : '';
      if (!text) return;
      if (!segmentOpen) {
        segment = '';
        segmentOpen = true;
        write(`\n\n## ${label} · ${now()}\n\n`);
      }
      segment += text;
      write(text);
      return;
    }
    if (update.sessionUpdate === 'tool_call') {
      toolsUsed = true;
      if (actsLater(update)) keepsHarness = true;
      segmentOpen = false;
      write(`\n\n- tool: ${update.title ?? update.kind ?? update.toolCallId ?? 'call'}${update.status ? ` (${update.status})` : ''}`);
      return;
    }
    if (update.sessionUpdate === 'tool_call_update' && (update.status === 'completed' || update.status === 'failed')) {
      segmentOpen = false;
      write(`\n  - ${update.title ?? update.toolCallId ?? 'call'}: ${update.status}`);
      return;
    }
    if (update.sessionUpdate === 'agent_thought_chunk' || update.sessionUpdate === 'plan') segmentOpen = false;
  };

  let self: Party | undefined;
  let pushes: Promise<unknown> = Promise.resolve();
  let stopping = false;
  /** Asked to stop (stop_agent, TaskStop, the session ending): the turn that ends now has nothing to report. */
  let stopRequested = false;
  const deliver = async (from: Party, body: string, kind: Message['kind']) => {
    try {
      // A parent on another device: the message goes to that device's bridge, which delivers it there.
      const sender = spec.remote && peerId ? readPeer(peerId) : undefined;
      const result = spec.remote
        ? sender
          ? await sendRemote(sender, { slug: spec.remote.device, query: spec.remote.parentId }, body, { kind, transcript }, { rate: false })
          : { ok: false as const, error: 'this agent has no session record' }
        : await deliverLocal(from, spec.parent.id, body, undefined, { kind, transcript });
      if (!result.ok) write(`\n\n> Not delivered to ${spec.parent.address}: ${result.error}\n`);
      return result.ok;
    } catch (err) {
      write(`\n\n> Not delivered to ${spec.parent.address}: ${(err as Error).message}\n`);
      return false;
    }
  };
  /**
   * Tell the parent something, as a message from this agent. A failed delivery is noted in the transcript. A
   * result the parent missed (busy past the confirm window) is sent again a few times, outside the queue, so a
   * permission request behind it isn't held up.
   */
  const tellParent = (body: string, kind: Message['kind']) => {
    const from = self;
    if (!from) return Promise.resolve(false);
    const sent = (pushes = pushes.then(() => deliver(from, body, kind)));
    if (kind === 'agent-result') {
      void (sent as Promise<boolean>).then(async (ok) => {
        for (let attempt = 1; !ok && attempt <= RESULT_RETRIES && !stopping; attempt++) {
          await new Promise((resolve) => setTimeout(resolve, resultRetryMs()).unref());
          if (stopping) return;
          write(`\n> Sending that result again (${attempt} of ${RESULT_RETRIES}).\n`);
          ok = await deliver(from, body, kind);
        }
      });
    }
    return sent as Promise<boolean>;
  };

  const takeHeldReport = (): string | undefined => {
    if (!peerId) return undefined;
    const file = path.join(peerDir(peerId), 'parent-report.json');
    const held = readJson<{ body?: string }>(file);
    try {
      fs.rmSync(file, { force: true });
    } catch {
      // already gone
    }
    return held?.body?.trim() || undefined;
  };

  const onTurnEnd = (result: { stopReason?: string; error?: string }) => {
    hadTurn = true;
    const rawFinal = segment.trim();
    const held = takeHeldReport();
    const final = !held ? rawFinal : !rawFinal ? held : rawFinal.includes(held) ? rawFinal : `${held}\n\n${rawFinal}`;
    segment = '';
    segmentOpen = false;
    write(`\n\n— turn ended${result.error ? `: ${result.error}` : result.stopReason ? `: ${result.stopReason}` : ''}\n`);
    const refused = !result.error && limitNotice(final);
    const why = result.error
      ? `The turn failed: ${result.error}.`
      : refused
        ? `The turn failed: that message is ${agentLabel(spec.harness)}'s own (a plan or usage limit), not the agent's work.`
        : result.stopReason && result.stopReason !== 'end_turn'
        ? `The turn stopped: ${result.stopReason}.`
        : '';
    const body = [final || '(The turn ended without a final message.)', why].filter(Boolean).join('\n\n');
    // A turn that errored failed, whatever text came before the error.
    const failed = !!result.error || refused;
    // The host's exit report carries the process code and resume instructions. Don't race it with the
    // pending request's generic transport error as the adapter exits.
    if (stopRequested || standalone || result.error === 'agent exited') return;
    void offerToTask({ kind: 'result', body, ...(failed ? { failed: true } : {}) }).then((taken) => {
      if (taken) write(`\n\n> Reported to ${spec.parent.address} as its task's result.\n`);
      else void tellParent(body, 'agent-result');
    });
  };

  /**
   * While the parent's server has an MCP task open on this agent (start_agent or a follow-up in Claude Code), the
   * report or permission request is the task's to take: see src/agent/task.ts. A task whose server went away
   * without closing it may be taken up again by the restarted server, so it gets the same wait. Otherwise, or when
   * no poll takes it in time, it goes to the parent as a message.
   */
  const offerToTask = async (event: Omit<TaskEvent, 'at'>): Promise<boolean> => {
    if (taskFollow(dir) === 'none') return false;
    const file = offerEvent(dir, event);
    const deadline = Date.now() + taskPickupMs();
    while (Date.now() < deadline && !stopping) {
      if (!fs.existsSync(file)) return true;
      await new Promise((resolve) => setTimeout(resolve, 200).unref());
    }
    if (!takeBack(file)) return true;
    // Nobody took the lost task up again (a plugin update changes the server Claude Code checks a task against):
    // the next event goes as a message at once, until a call about this agent opens a task again.
    if (taskFollow(dir) === 'lost') {
      forgetLostTasks(dir);
      write(`\n\n> Its task in ${spec.parent.address} was lost when that session's telepathy server restarted; this went as a message.\n`);
    }
    return false;
  };

  /** telepathy's own auto mode for this agent, started on its first review (src/agent/reviewer.ts). */
  let reviewer: Reviewer | undefined;
  const review = () =>
    (reviewer ??= createReviewer(
      spec,
      { bin, args: acpArgs(harness.acp!, bin), env: launchEnv(spec.harness) },
      () => self?.address ?? `${spec.harness}:${spec.slug}`,
      (line) => log.write(line.endsWith('\n') ? line : `${line}\n`),
    ));

  const askPermission = async (params: unknown, what: string): Promise<boolean> => {
    if (!self) return false;
    // What the parent already allowed (set_permission_mode, or "always" on an earlier answer) goes ahead.
    const info = requestInfo(params, what);
    const policy = readPolicy(dir);
    const allowed = allowedBy(policy, info, [spec.cwd, ...(spec.worktree ? [spec.worktree.path] : [])]);
    if (allowed) {
      write(`\n\n- allowed without asking: ${what} (allowed: ${allowed})`);
      return true;
    }
    let reviewed = '';
    // The reviewer stands in for an auto mode the harness lacks; one that has its own already decided to ask.
    if (policy.mode === 'auto' && state.noAutoMode) {
      write(`\n\n- reviewing: ${what}`);
      const verdict = await review().review(info, policy.model);
      if (stopping) return false;
      if (verdict.allow) {
        write(`\n  - allowed by the reviewer: ${verdict.reason}`);
        return true;
      }
      write(`\n  - the reviewer left it to ${spec.parent.address}: ${verdict.reason}`);
      reviewed = `The reviewer did not approve it on its own: ${verdict.reason.replace(/\.$/, '')}.\n`;
    }
    const prefixes = suggestPrefixes(info);
    const id = `p-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
    ensureDir(permissionsDir(dir));
    writeJsonAtomic(permissionRequestFile(dir, id), {
      id,
      label: what,
      at: new Date().toISOString(),
      ...(info.command ? { command: info.command } : {}),
      ...(prefixes.length ? { prefixes } : {}),
    });
    write(`\n\n- permission requested: ${what} (asked ${spec.parent.address}, request ${id})`);
    // Listed as waiting while the request is with the parent, and only then.
    if (peerId) writeStatus(peerId, 'waiting');
    let undeliverable = false;
    const minutes = Math.round(permissionWaitMs() / 60_000);
    const listed = prefixes.map((p) => `"${p}"`).join(', ');
    if (standalone) {
      if (info.command && !what.includes(info.command)) write(`\n  - command: ${info.command}`);
      if (listed) write(`\n  - eligible prefixes for --always: ${listed}`);
      write(`\n  - answer within ${minutes} minutes with telepathy answer-permission ${self.address} ${id} allow or deny`);
    }
    const asMessage = () =>
      tellParent(
        `${self!.address} asks for permission: ${what}.\n${reviewed}` +
          `Ask your user, then call answer_permission with agent "${self!.address}", request "${id}" and allow true or false` +
          (prefixes.length ? ` (with always true, ${listed} won't be asked about again)` : '') +
          `. Without an answer within ${minutes} minutes it is denied. To be asked less: set_permission_mode allows commands by prefix` +
          (state.noAutoMode && policy.mode === 'ask' ? ", or turns telepathy's auto mode back on, where a reviewer approves routine requests." : '.'),
        'permission',
      ).then((ok) => {
        if (!ok) undeliverable = true;
      });
    if (!standalone) void offerToTask({
      kind: 'permission',
      body: `${self.address} asks for permission: ${what}.${reviewed ? `\n${reviewed.trim()}` : ''}`,
      request: id,
      ...(prefixes.length ? { prefixes } : {}),
    }).then((taken) => (taken ? undefined : asMessage()));
    const deadline = Date.now() + permissionWaitMs();
    while (Date.now() < deadline && !undeliverable) {
      const answer = readJson<PermissionAnswer>(permissionAnswerFile(dir, id));
      if (answer) {
        write(`\n  - ${answer.allow ? 'allowed' : 'denied'} by ${spec.parent.address}`);
        if (peerId && !stopping) writeStatus(peerId, 'busy');
        return answer.allow === true;
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    write(`\n  - denied: ${undeliverable ? 'the request could not be delivered' : 'no answer in time'}`);
    if (peerId && !stopping) writeStatus(peerId, 'busy');
    return false;
  };

  write(
    resuming
      ? `\n\n# Resumed by a message from ${spec.parent.address} [${spec.parent.id}] at ${new Date().toISOString()}, in ${spec.cwd}\n`
      : `# ${label} agent: ${spec.description}\n\nStarted by ${spec.parent.address} [${spec.parent.id}] at ${new Date().toISOString()}, ` +
          `in ${spec.cwd}.\n`,
  );

  let raw: AcpSession;
  let peerId: string | undefined;
  /** Starts the harness: new, or with a saved conversation loaded. */
  const open = (resumeSessionId?: string, ownedResume?: boolean) =>
    startAcpSession({
      agent: spec.harness,
      bin,
      args: acpArgs(harness.acp!, bin),
      cwd: spec.cwd,
      headless: true,
      env: launchEnv(spec.harness, spec.slug),
      emit: (line) => {
        log.write(line.endsWith('\n') ? line : `${line}\n`);
        if (/no telepathy tools/.test(line) && !peerId) notes.push('It has no telepathy tools, so it cannot message other sessions. Its final message still reaches you.');
      },
      stream: () => {},
      trace: (line) => log.write(line),
      onSessionUpdate,
      ...(resumeSessionId ? { resumeSessionId, ownedResume } : {}),
      onTurnEnd,
      askPermission,
      onTurnSettled: () => {
        lastActive = Date.now();
        if (peerId) writeStatus(peerId, 'idle');
        if (state.working) {
          state.working = false;
          save();
        }
      },
    });
  try {
    raw = await open(resuming, spec.nativeOwned === true);
  } catch (err) {
    out.end();
    return fail(explainStartError(spec.harness, bin, (err as Error).message));
  }
  replaying = false;
  segment = '';
  segmentOpen = false;
  if (resuming && !raw.resumed) {
    // A new session would be an agent that remembers nothing of its task: say so rather than go on in one.
    raw.close();
    write(`\n\n— not resumed: ${label} could not load session ${resuming}\n`);
    out.end();
    return fail(`could not load its saved conversation (session ${resuming})`);
  }

  const pluginPeer = pluginInstalled(spec.harness);
  /** The peer is the session the harness's own plugin registers, under the process that runs it now. */
  const claim = (from: AcpSession) => claimPluginSession(spec.harness, from.child.pid!, from.sessionId, spec.cwd, spec.slug);

  /** A harness that rested is started again: same conversation, same mode, model and effort. */
  const wake = async (): Promise<AcpSession> => {
    write(`\n\n— waking: ${label} loads its saved conversation (${now()})\n`);
    replaying = true;
    standing = new StandingProcesses();
    toolsUsed = false;
    let next: AcpSession | undefined;
    try {
      next = await open(raw.sessionId, true);
      if (!next.resumed) throw new Error('it could not load its saved conversation');
      const again = new SessionSettings(next.request, next.sessionId, next.created);
      next.onConfigChanged((update) => again.update(update));
      await again.apply({ model: spec.model, effort: spec.effort }, true);
      settings.adopt(again);
    } catch (err) {
      next?.close();
      await next?.exited;
      throw err;
    } finally {
      replaying = false;
      segment = '';
      segmentOpen = false;
      lastActive = Date.now();
    }
    if (pluginPeer && next.child.pid && peerId) {
      claim(next);
      focusSessionOwner(peerId, next.child.pid);
    }
    learnStanding(next);
    state.resting = false;
    save();
    return next;
  };
  let wakeError: string | undefined;
  const session: RestingSession = restingSession(raw, wake, (error) => {
    wakeError = error;
  });
  /** The MCP servers come up over the first seconds. What starts after the first tool call may be the agent's own. */
  const learnStanding = (from: AcpSession) => {
    const mine = standing;
    for (const ms of [0, 1500, 4000, 8000]) {
      setTimeout(() => {
        if (mine === standing && !toolsUsed && from.child.pid && from.child.exitCode === null) mine.note(from.child.pid);
      }, ms).unref();
    }
  };
  learnStanding(raw);

  const settings = new SessionSettings(session.request, session.sessionId, session.created);
  session.onConfigChanged((update) => settings.update(update));
  try {
    const applied = await settings.apply({ model: spec.model, effort: spec.effort }, true);
    state.settings = applied.settings;
    if (!applied.auto) state.noAutoMode = true;
    notes.push(...applied.notes);
  } catch (err) {
    session.close();
    out.end();
    return fail((err as Error).message);
  }

  peerId =
    pluginPeer && raw.child.pid
      ? claim(raw)
      : registerHostedPeer(spec.harness, spec.cwd, spec.slug).peerId;
  writeHosted(peerId, standalone ? undefined : spec.parent.address);
  const peer = readPeer(peerId);
  self = { id: peerId, agent: spec.harness, name: peer?.name ?? spec.slug, address: peer?.address ?? `${spec.harness}:${spec.slug}` };
  writeStatus(peerId, 'idle');
  writeHeadlessRecord({
    name: spec.slug,
    slug: spec.slug,
    agent: spec.harness,
    peerId,
    pid: process.pid,
    procStart: state.procStart,
    cwd: spec.cwd,
    logFile: transcript,
    harnessSessionId: session.sessionId,
    startedAt: spec.createdAt,
  });

  const setWorking = (value: boolean) => {
    if (!!state.working === value) return;
    state.working = value;
    save();
  };
  /** A turn is running from now on, unless the agent never takes this prompt. */
  const submit = (text: string, stillPending?: () => boolean, withdrawn?: () => boolean, onStart?: () => void, claim?: () => boolean, operator = false) => {
    setWorking(true);
    // Busy only once the prompt goes: OpenCode's plugin steers what arrives while the agent is busy, and would
    // otherwise take this very message.
    const accepted = session.prompt(text, stillPending, withdrawn, () => {
      setWorking(true);
      writeStatus(peerId, 'busy');
      onStart?.();
    }, claim, operator);
    void accepted.then((ok) => {
      if (!ok && !session.busy()) {
        setWorking(false);
        writeStatus(peerId, 'idle');
      }
    });
    return accepted;
  };
  const controls = serveControls(dir, session, settings, write,
    (text) => submit(text, undefined, undefined, () => {
      segmentOpen = false;
      write(`\n\n## You · ${now()}\n\n${text}`);
    }, undefined, true),
    ({ model, effort }) => {
      // A stopped child resumes on its last selections, including a model's new default effort.
      const current = [model?.current && `model ${model.current}`, effort?.current && `effort ${effort.current}`];
      state.settings = [...(state.settings ?? []).filter((s) => s.startsWith('mode ')), ...current.filter((s): s is string => !!s)];
      spec.model = model?.choices.some((c) => c.value === model.current) ? model.current : undefined;
      spec.effort = effort?.choices.some((c) => c.value === effort.current) ? effort.current : undefined;
      writeSpec(dir, spec);
      save();
    });
  Object.assign(state, { status: 'ready', peerId, address: self.address, sessionId: session.sessionId, notes, control: controls.id });
  save();
  const stopPump = startInboxPump(peerId, (text, stillPending, withdrawn, claim) =>
    submit(text, stillPending, withdrawn, () => write(`\n\n## Message · ${now()}\n\n${text}`), claim),
  );

  const task: Message = {
    id: newMessageId(),
    from: spec.parent,
    to: self,
    body:
      `${spec.prompt}\n\n` +
      `(You are an agent ${spec.parent.address} started with telepathy's start_agent for this task: ${spec.description}. ` +
      `Work on it on your own. When you are done, end your turn with your final report as your last message: telepathy ` +
      `delivers that message to ${spec.parent.address} with your transcript, so don't also send it with send_message. ` +
      `${spec.parent.address} may send you follow-ups.)`,
    sentAt: new Date().toISOString(),
  };
  // A resumed agent already has its task; the message that resumed it comes through the inbox like any other.
  if (standalone && !resuming && spec.prompt) {
    write(`\n\n## You · ${now()}\n\n${spec.prompt}`);
    void submit(spec.prompt, undefined, undefined, undefined, undefined, true);
  } else if (!resuming && !standalone && spec.prompt.trim()) {
    const taskText = formatAsUserTurn(task);
    write(`\n\n## Task from ${spec.parent.address} · ${now()}\n\n${taskText}`);
    void submit(taskText);
  }

  // Run only while this host is in use, without delaying its first turn.
  void maintainOnUse().catch(() => {});

  // The parent session has ended (not just its MCP server, which a plugin reload restarts): stop with it. A parent
  // on another device is looked for in that device's listing; while the device is out of reach, nobody can tell,
  // so the agent waits longer before it stops.
  let goneSince: number | undefined;
  let stopReason: string | undefined;
  const orphan = orphanMs(spec.parent.agent);
  const unreachable = Math.max(orphan, unreachableMs());
  const watch = setInterval(() => {
    if (standalone) return;
    const present = parentPresent(spec);
    if (present === true) {
      goneSince = undefined;
      return;
    }
    goneSince ??= Date.now();
    const limit = present === undefined ? unreachable : orphan;
    if (Date.now() - goneSince > limit) {
      stopReason =
        present === undefined
          ? `the device ${spec.parent.address} is on has been out of reach for ${span(limit)}`
          : `${spec.parent.address} has been gone for ${span(orphan)}`;
      write(`\n\n— stopped: ${stopReason}\n`);
      stopRequested = true;
      session.close();
    }
  }, Math.min(5000, Math.max(250, orphan / 3)));
  // Between tasks the harness is only memory: close it, stay reachable, and start it again for the next message.
  const restAfter = restAfterMs();
  const restTimer = Number.isFinite(restAfter) && session.canLoad
    ? setInterval(() => {
        if (session.resting() || stopRequested || !hadTurn || keepsHarness || state.working || session.busy() || session.pending()) return;
        if (Date.now() - lastActive < restAfter || pendingMessages(peerId!).length) return;
        const left = session.child.pid ? standing.left(session.child.pid) : undefined;
        if (!left || left.length) {
          // Look again after another while, not on every tick.
          lastActive = Date.now();
          log.write(left ? `not resting: still running ${left.slice(0, 3).join(' | ').slice(0, 300)}\n` : 'not resting: the process list could not be read\n');
          return;
        }
        state.resting = true;
        save();
        write(`\n\n— resting: nothing to do for ${span(restAfter)}, so its ${label} process is closed until the next message (${now()})\n`);
        reviewer?.close();
        reviewer = undefined;
        void session.rest().then((rested) => {
          if (!rested) {
            state.resting = false;
            save();
          } else if (session.resting() && pluginPeer) {
            holdPluginSession(spec.harness, peerId!, session.sessionId, spec.cwd);
            writeStatus(peerId!, 'idle');
          }
        });
      }, Math.min(30_000, Math.max(200, restAfter / 4)))
    : undefined;
  const shutdown = () => {
    stopReason ??= 'it was stopped (stop_agent, or a signal)';
    stopRequested = true;
    session.close();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  const code = await session.exited;
  controls.close();
  if (!stopRequested) {
    // The harness ended on its own (a crash, a sign-out): the parent hears it instead of finding the agent gone.
    stopReason = wakeError
      ? `its ${agentLabel(spec.harness)} process was closed while it had nothing to do, and could not be started again: ${wakeError}`
      : `its ${agentLabel(spec.harness)} process exited${code ? ` with code ${code}` : ''}`;
    write(`\n\n— stopped: ${stopReason}\n`);
    const body = `${self?.address ?? spec.slug} stopped: ${stopReason}. Its transcript: ${transcriptFile(dir)}. A message to it with telepathy's send_message resumes it in its saved conversation.`;
    if (!standalone && !(await offerToTask({ kind: 'result', body, failed: true }))) await tellParent(body, 'agent-result');
  }
  stopping = true;
  reviewer?.close();
  clearInterval(watch);
  clearInterval(restTimer);
  stopPump();
  await pushes.catch(() => undefined);
  await session.finishHistory();
  clearHosted(peerId);
  notePeerExit(peerId);
  fs.rmSync(peerDir(peerId), { recursive: true, force: true });
  if (spec.worktree) state.worktreeKept = !removeCleanWorktree(spec);
  write(`\n\n— stopped at ${new Date().toISOString()}${state.worktreeKept ? `; its worktree ${spec.worktree?.path} (branch ${spec.worktree?.branch}) has changes and was kept` : ''}\n`);
  await new Promise<void>((resolve) => out.end(() => resolve()));
  log.end();
  // Last, so whoever waits for `stopped` reads a finished transcript.
  state.status = 'stopped';
  state.resting = false;
  if (stopReason) state.stopReason = stopReason;
  state.stoppedAt = new Date().toISOString();
  save();
  return 0;
}


