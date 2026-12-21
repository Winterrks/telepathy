import { parseArgs } from 'node:util';
import { answerChild, setChildPermissions, startChild, stopChild } from '../agent/commands.ts';
import { listOptions, formatOptions, listSessions, resolveSession, sendCommand, viewSession } from '../bridge/console.ts';
import { selectedHarness } from '../acp/catalog.ts';
import { entryFor } from '../agent/console.ts';
import { stopAgentEntry } from '../agent/tools.ts';
import { type Agent } from '../core/agents.ts';
import { type Peer } from '../core/peers.ts';
import { type ToolResult } from '../core/tools.ts';
import { openWeb, stopWeb } from '../web/launch.ts';

export const CONSOLE_HELP = `  telepathy web [agent] [--no-open]         Open the dashboard or one session in a browser
  telepathy web --stop                      Pause the dashboard until telepathy web is run again
  telepathy agents [--device NAME] [--json]
  telepathy send <agent> <message>          Use - for stdin
  telepathy transcript <agent> [--follow]
  telepathy list-options [--harness NAME] [--device NAME] [--json]
  telepathy set-model <agent> [--model ID] [--effort LEVEL]
  telepathy start-agent <harness> [prompt] [--name NAME] [--foreground] [--cwd DIR] [--device NAME]
                        [--model ID] [--effort LEVEL] [--worktree] [--mode auto|ask] [--allow PREFIX ...]
  telepathy stop-agent <agent>
  telepathy answer-permission <agent> <request> allow|deny [--always]
  telepathy set-permission-mode <agent> [--mode auto|ask] [--allow PREFIX ... | --clear-allow] [--model ID]`;

const safeTerminal = (text: string) => text.replaceAll(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');
const output = ({ text, isError }: ToolResult) => {
  (isError ? console.error : console.log)(safeTerminal(text));
  return isError ? 1 : 0;
};

const identity = (agent: Agent = 'codex'): Peer => ({
  agent, id: 'telepathy-console', address: 'telepathy:console', name: 'Telepathy console',
  cwd: process.cwd(), pid: process.pid, hasListener: false, hasServer: false,
});

async function messageText(words: string[]) {
  if ((words.length === 1 && words[0] === '-') || (!words.length && !process.stdin.isTTY)) {
    let text = '';
    for await (const part of process.stdin.setEncoding('utf8')) {
      text += part;
      if (text.length > 100_000) throw new Error('Message too long.');
    }
    return text;
  }
  return words.join(' ');
}

const aliases: Record<string, string> = {
  webui: 'web', open: 'web', peers: 'agents', 'list-peers': 'agents', 'send-message': 'send', 'read-messages': 'transcript',
  options: 'list-options', model: 'set-model', start: 'start-agent',
};
const flag = { type: 'boolean' } as const;
const value = { type: 'string' } as const;
const deviceOptions = { device: value, environment: value };
const permissionOptions = { mode: value, allow: { type: 'string', multiple: true } as const, model: value };
const options = {
  web: { 'no-open': flag, stop: flag, agent: value },
  agents: { ...deviceOptions, json: flag },
  send: {},
  transcript: { follow: { type: 'boolean', short: 'f' } as const },
  'list-options': { ...deviceOptions, harness: value, json: flag },
  'set-model': { model: value, effort: value },
  'start-agent': { ...deviceOptions, ...permissionOptions, effort: value, name: value, description: value, cwd: value, foreground: flag, worktree: flag, prompt: value, harness: value },
  'stop-agent': {},
  'answer-permission': { always: flag },
  'set-permission-mode': { ...permissionOptions, 'clear-allow': flag },
};

export function consoleCommand(name: string): string | undefined {
  const cmd = name.replaceAll('_', '-');
  if (Object.hasOwn(options, cmd)) return cmd;
  if (Object.hasOwn(aliases, cmd)) return aliases[cmd];
}

export async function runConsole(cmd: string, args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true, options: { ...options[cmd as keyof typeof options], help: { type: 'boolean', short: 'h' } },
  });
  const v = values as {
    help?: boolean; device?: string; environment?: string; harness?: string; json?: boolean;
    model?: string; effort?: string; prompt?: string; name?: string; cwd?: string; description?: string;
    mode?: 'auto' | 'ask'; allow?: string[]; always?: boolean; 'clear-allow'?: boolean;
    foreground?: boolean; worktree?: boolean; follow?: boolean; stop?: boolean; 'no-open'?: boolean; agent?: string;
  };
  if (v.help) { console.log(CONSOLE_HELP); return 0; }
  const [first, ...rest] = positionals;
  const device = v.device ?? v.environment;
  if (v.device && v.environment && v.device !== v.environment) throw new Error('Specify one device.');
  if (v.mode && v.mode !== 'auto' && v.mode !== 'ask') throw new Error('Mode must be auto or ask.');
  if (cmd === 'web') {
    if (rest.length || (v.agent && first) || (v.stop && (first || v.agent || v['no-open']))) throw new Error('Use telepathy web [agent] [--no-open] or telepathy web --stop.');
    if (v.stop) { console.log(await stopWeb()); return 0; }
    const query = v.agent ?? first;
    const target = query ? await resolveSession(query) : undefined;
    try {
      console.log(await openWeb(target?.id, !v['no-open']));
    } catch (e) {
      throw new Error(`${(e as Error).message} To print a private URL, use telepathy web ${query ? query + ' ' : ''}--no-open.`);
    }
    return 0;
  }
  if (cmd === 'agents') {
    if (first) throw new Error('Use telepathy agents [--device NAME] [--json].');
    const list = await listSessions(device);
    if (v.json) console.log(JSON.stringify(list, null, 2));
    else {
      console.log(list.sessions.length ? 'agent\tstatus\tmodel\teffort\tfolder\tref' : 'No Telepathy ACP sessions are running.');
      for (const s of list.sessions) console.log(safeTerminal([s.address, s.status, s.model ?? '-', s.effort ?? '-', s.cwd, s.ref].join('\t')));
      for (const note of list.notices) console.error(safeTerminal(note));
    }
    return list.notices.length && !list.sessions.length ? 1 : 0;
  }
  if (cmd === 'list-options') {
    if (rest.length || (v.harness && first)) throw new Error('Specify one harness.');
    const devices = await listOptions({ device, harness: v.harness ?? first });
    console.log(v.json ? JSON.stringify(devices, null, 2) : safeTerminal(formatOptions(devices)));
    return devices.every((d) => d.error) ? 1 : 0;
  }
  if (cmd === 'start-agent') {
    const harness = selectedHarness(v.harness ?? first);
    if (!harness) throw new Error('Specify a harness. Use telepathy list-options to see them.');
    const words = v.harness ? positionals : rest;
    if (v.prompt && words.length) throw new Error('Specify a single prompt.');
    const prompt = v.prompt ?? (words.length ? await messageText(words) : '');
    const description = v.description || v.name || `${harness} session`;
    return output(await startChild(identity(harness), {
      harness, description, prompt, device, model: v.model, effort: v.effort, name: v.name, cwd: v.cwd, foreground: v.foreground,
      isolation: v.worktree ? 'worktree' : undefined,
      permissions: v.mode || v.allow ? { mode: v.mode, allow: v.allow } : undefined,
    }, true));
  }
  if (!first) throw new Error(`Specify an agent address for telepathy ${cmd}.`);
  if (cmd === 'answer-permission') {
    const [request, decision] = rest;
    if (rest.length !== 2 || !['allow', 'deny'].includes(decision) || (decision === 'deny' && v.always)) {
      throw new Error('Use telepathy answer-permission <agent> <request> allow|deny [--always].');
    }
    return output(await answerChild(identity(), { agent: first, request, allow: decision === 'allow', always: v.always }));
  }
  if (cmd !== 'send' && cmd !== 'set-model' && rest.length) throw new Error(`Unexpected argument: ${rest[0]}`);
  if (cmd === 'set-permission-mode') {
    if (v['clear-allow'] && v.allow) throw new Error('Choose --clear-allow or --allow.');
    return output(await setChildPermissions(identity(), { agent: first, mode: v.mode, allow: v['clear-allow'] ? [] : v.allow, model: v.model }));
  }
  if (cmd === 'stop-agent' && first.includes('@')) return output(await stopChild(identity(), first));
  const row = await resolveSession(first);
  if (cmd === 'stop-agent') {
    const entry = entryFor(row.id);
    const stopped = await stopAgentEntry(entry);
    if (stopped?.status !== 'stopped') throw new Error(`${row.address} has not confirmed shutdown.`);
    console.log(`Stopped ${row.address}.`);
    return 0;
  }
  if (cmd === 'transcript') {
    let after = 0;
    for (;;) {
      const view = await viewSession(row.id, { after });
      process.stdout.write(safeTerminal(view.transcript.text));
      after = view.transcript.end;
      if (after < view.transcript.size) continue;
      if (!v.follow) return 0;
      await new Promise((resolve) => setTimeout(resolve, 750));
    }
  }
  if (cmd === 'set-model' && (rest.length > 1 || (rest.length && v.model))) throw new Error('Specify a single model.');
  const result = await sendCommand(row.id, cmd === 'send'
    ? { op: 'send', message: await messageText(rest) }
    : { op: 'model', model: v.model ?? rest[0], effort: v.effort });
  return output(result.ok ? result : { text: result.error, isError: true });
}
