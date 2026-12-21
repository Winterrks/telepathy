import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AcpSession } from './host.ts';
import { maintainOnUse } from '../history/maintenance.ts';
import { serveControls } from './controls.ts';
import { SessionSettings } from '../agent/configure.ts';
import { type AgentState, runsDir, transcriptFile, writeSpec, writeState } from '../agent/spec.ts';
import { type Agent, agentLabel } from '../core/agents.ts';
import { readPeer } from '../core/peers.ts';
import { procStart } from '../core/proc.ts';
import { writeStatus } from '../core/status.ts';

/** ACP only. A plain TUI, reviewer, discovery probe or non-ACP headless process never registers here. */
export function terminalSession(harness: Agent, cwd: string) {
  const dir = path.join(runsDir(), crypto.randomUUID());
  let file: fs.WriteStream | undefined;
  let segment = false;
  let peerId: string;
  const state: AgentState = { status: 'ready', pid: process.pid, procStart: procStart(process.pid) };
  const write = (s: string) => file?.write(s);
  const mark = (label: string) => write(`\n\n## ${label} · ${new Date().toLocaleTimeString()}\n\n`);
  return {
    hooks: {
      onPrompt(text: string) {
        if (!file) return;
        segment = false;
        mark(text.startsWith('<telepathy-peer-message ') ? 'Message' : 'You');
        write(text);
        state.working = true;
        writeStatus(peerId, 'busy');
        writeState(dir, state);
      },
      onSessionUpdate(params: unknown) {
        if (!file) return; // replay during session/load
        const update = (params as { update?: { sessionUpdate?: string; title?: string; status?: string; content?: { text?: string } } })?.update;
        if (update?.sessionUpdate === 'agent_message_chunk' && update.content?.text) {
          if (!segment) mark(agentLabel(harness));
          segment = true;
          write(update.content.text);
        } else if (update?.sessionUpdate === 'tool_call' || update?.sessionUpdate === 'tool_call_update') {
          segment = false;
          if (update.title || update.status) write(`\n\n- tool: ${update.title ?? 'call'} (${update.status ?? 'running'})`);
        }
      },
      onTurnEnd(result: { stopReason?: string; error?: string }) {
        if (!file) return;
        segment = false;
        write(`\n\n— turn ended: ${result.error ?? result.stopReason ?? 'done'}\n`);
        state.working = false;
        writeState(dir, state);
      },
    },
    attach(session: AcpSession, id: string) {
      peerId = id;
      const address = readPeer(id)?.address ?? `${harness}:${id}`;
      const slug = address.slice(harness.length + 1);
      const createdAt = new Date().toISOString();
      writeSpec(dir, {
        harness, slug, cwd, createdAt, description: path.basename(cwd) || slug, prompt: '', origin: 'run', nativeOwned: !session.resumed,
        parent: { agent: harness, id: 'terminal', address: 'telepathy:run', name: 'Terminal' },
      });
      file = fs.createWriteStream(transcriptFile(dir), { mode: 0o600 });
      const settings = new SessionSettings(session.request, session.sessionId, session.created);
      const controls = serveControls(dir, session, settings, write,
        (text) => session.prompt(text, undefined, undefined, undefined, undefined, true), () => {});
      Object.assign(state, { address, peerId, control: controls.id, sessionId: session.sessionId });
      writeState(dir, state);
      void maintainOnUse().catch(() => {});
      void session.exited.then(() => {
        controls.close();
        file?.end();
        file = undefined;
        writeState(dir, { ...state, status: 'stopped', stoppedAt: new Date().toISOString() });
      });
    },
  };
}
