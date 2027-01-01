import path from 'node:path';
import { type Agent, isAgentProcess } from './agents.ts';
import { peerDir, readJson, stateDir } from './paths.ts';
import { commandLines, isStillSameProcess, type ProcInfo, processTable } from './proc.ts';

/** What telepathy's MOSS plugin keeps beside a bot's or session's peer, for as long as it lives on this device. */
export interface MossRecord {
  /** A session's title in MOSS, which also reaches it. A bot has none: its name is its address. */
  title?: string;
  /** A bot's id in MOSS, once it was heard. */
  bot?: string;
  /** When it was last seen working, writing or being written to. */
  usedAt?: string;
}

export const mossRecordFile = (id: string) => path.join(peerDir(id), 'moss.json');
export const mossRecord = (id: string): MossRecord | undefined => readJson<MossRecord>(mossRecordFile(id));

/** MOSS's engine, while telepathy's plugin runs in it. */
export interface MossEngine {
  pid: number;
  start?: string;
}

export const mossEngineFile = () => path.join(stateDir(), 'moss-engine.json');

const SHELL = /^-?(?:(?:ba|z|da|fi|tc|c|k)?sh|login|tmux|screen)$/;
/** Started to speak ACP: `claude-agent-acp`, `codex-acp`, `opencode acp`, `copilot --acp`, `grok agent stdio`. */
const ACP = /(?:^|[^a-z])acp(?:[^a-z]|$)|\bagent stdio\b/i;

/**
 * Whether MOSS runs this agent as one of its own sessions. That session has its `moss:` name, so the agent's own copy
 * of telepathy gives it no second one. An agent someone starts in MOSS's terminal, or a bot runs as a command, is a
 * session of its own: there a shell stands between it and MOSS, or nothing in the chain speaks ACP.
 */
export function runsInMoss(agent: Agent, pid: number): boolean {
  if (agent === 'moss') return false;
  const engine = readJson<MossEngine>(mossEngineFile());
  if (!engine || typeof engine.pid !== 'number' || !isStillSameProcess(engine.pid, engine.start)) return false;
  const table = processTable();
  const chain: ProcInfo[] = [];
  for (let at = table.get(pid); at && at.pid !== engine.pid; at = table.get(at.ppid)) {
    if (chain.push(at) > 12 || at.ppid <= 1) return false;
  }
  // Almost every agent ends here: MOSS is not above it.
  if (!chain.length || chain.at(-1)?.ppid !== engine.pid) return false;
  const lines = commandLines();
  const args = (p: ProcInfo) => lines.get(p.pid) ?? p.comm;
  if (chain.some((p) => SHELL.test(path.basename(p.comm))) || !chain.some((p) => ACP.test(args(p)))) return false;
  // Between the agent and MOSS there is only what starts it: its ACP adapter, or a wrapper of the agent's own.
  return chain.slice(1).every((p) => ACP.test(args(p)) || isAgentProcess(agent, p.comm, () => args(p)) || args(p).includes(agent));
}
