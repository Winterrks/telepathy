#!/usr/bin/env node
// One stand-in for every harness CLI. The test names it with FAKE_ARGV0 (claude, codex, gemini, …).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';

const name = process.env.FAKE_ARGV0 || 'harness';
const args = process.argv.slice(2);
const logFile = process.env.FAKE_HARNESS_LOG;

function log(event) {
  if (!logFile) return;
  fs.appendFileSync(logFile, JSON.stringify({ cmd: name, args, pid: process.pid, ...event }) + '\n');
}

log({
  event: 'start',
  cwd: process.cwd(),
  name: process.env.TELEPATHY_NAME,
  home: process.env.TELEPATHY_HOME,
  claudeConfig: process.env.CLAUDE_CONFIG_DIR,
  pluginDirs: process.env.CLAUDE_CODE_PLUGIN_DIRS,
});

const stop = () => process.exit(0);
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

// session/prompt requests not answered yet: a turn is running while this is not empty.
const openPrompts = new Set();
const send = (obj) => {
  if (obj && obj.id !== undefined && !obj.method) openPrompts.delete(obj.id);
  process.stdout.write(JSON.stringify(obj) + '\n');
};
// FAKE_ACP_STEERING: codex-acp's `_session/steering`. A steered message lands in the thread's rollout under
// CODEX_HOME, which is how the host knows Codex has it; FAKE_ACP_STEER_DROP answers "injected" and drops it.
const rolloutOf = (sessionId) =>
  path.join(process.env.CODEX_HOME || '', 'sessions', '2026', '12', '07', `rollout-2026-12-07T10-00-00-${sessionId}.jsonl`);

function readHookState() {
  try {
    return JSON.parse(fs.readFileSync(process.env.FAKE_CODEX_HOOK_STATE, 'utf8'));
  } catch {
    return {};
  }
}

function isAcp() {
  return (
    args.includes('--acp') ||
    args[0] === 'acp' ||
    (args[0] === 'agent' && args[1] === 'stdio') ||
    name === 'claude-agent-acp' ||
    name === 'claude-code-acp' ||
    name === 'codex-acp' ||
    name === 'antigravity-acp' ||
    name === 'agy_acp_server.par'
  );
}

if (args[0] === '--version') {
  // FAKE_VERSION_HANGS: what a program macOS holds for an approval does, which is nothing.
  if (process.env.FAKE_VERSION_HANGS === '1') setInterval(() => {}, 1 << 30);
  else {
    console.log(`${name} 0.0.0-fake`);
    process.exit(0);
  }
} else if (args.includes('--sleep')) {
  setInterval(() => {}, 1 << 30);
} else if (name === 'codex' && args[0] === 'app-server') {
  // `app-server proxy` is Codex's shared background server over WebSocket. FAKE_CODEX_DAEMON=1: one is running and
  // answers like the app-server below; otherwise the proxy finds none and exits.
  const daemon = args[1] === 'proxy';
  if (daemon && process.env.FAKE_CODEX_DAEMON !== '1') {
    process.stderr.write('Error: the app-server daemon is not running\n');
    process.exit(1);
  }
  let send = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');
  const handle = (msg) => {
    log({ event: 'rpc', via: daemon ? 'daemon' : 'app-server', method: msg.method, id: msg.id, params: msg.params });
    if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'fake-codex' } });
    else if (msg.method === 'thread/start') {
      send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: process.env.FAKE_THREAD_ID || 'thread-fake-1' } } });
    } else if (msg.method === 'thread/resume') {
      send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: msg.params?.threadId } } });
    } else if (msg.method === 'turn/start') send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn-1' } } });
    else if (msg.method === 'hooks/list' && process.env.FAKE_CODEX_HOOKS) {
      // FAKE_CODEX_HOOKS: [{ key, eventName, trustStatus, currentHash }]; approvals persist in FAKE_CODEX_HOOK_STATE.
      const approved = readHookState();
      const hooks = JSON.parse(process.env.FAKE_CODEX_HOOKS).map((hook) => ({
        pluginId: 'telepathy@telepathy',
        source: 'plugin',
        ...hook,
        trustStatus: approved[hook.key] === hook.currentHash ? 'trusted' : hook.trustStatus,
      }));
      send({ jsonrpc: '2.0', id: msg.id, result: { data: [{ cwd: msg.params?.cwds?.[0] ?? '', hooks, warnings: [], errors: [] }] } });
    } else if (msg.method === 'config/batchWrite' && process.env.FAKE_CODEX_HOOK_STATE) {
      const approved = readHookState();
      for (const edit of msg.params?.edits ?? []) {
        if (edit.keyPath !== 'hooks.state') continue;
        for (const [key, value] of Object.entries(edit.value ?? {})) approved[key] = value.trusted_hash;
      }
      fs.writeFileSync(process.env.FAKE_CODEX_HOOK_STATE, JSON.stringify(approved));
      send({ jsonrpc: '2.0', id: msg.id, result: { status: 'ok', version: 'v1', filePath: 'config.toml' } });
    } else if (msg.id !== undefined && msg.method) send({ jsonrpc: '2.0', id: msg.id, result: {} });
  };
  if (!daemon) {
    readline.createInterface({ input: process.stdin }).on('line', (line) => {
      try {
        handle(JSON.parse(line));
      } catch {
        // not JSON
      }
    });
  } else {
    send = (obj) => {
      const payload = Buffer.from(JSON.stringify(obj));
      const header =
        payload.length < 126 ? Buffer.from([0x81, payload.length]) : Buffer.from([0x81, 126, payload.length >> 8, payload.length & 0xff]);
      process.stdout.write(Buffer.concat([header, payload]));
    };
    let buf = Buffer.alloc(0);
    let upgraded = false;
    process.stdin.on('data', (data) => {
      buf = Buffer.concat([buf, data]);
      if (!upgraded) {
        const end = buf.indexOf('\r\n\r\n');
        if (end < 0) return;
        buf = buf.subarray(end + 4);
        upgraded = true;
        process.stdout.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
      }
      while (buf.length >= 6) {
        let len = buf[1] & 0x7f;
        let offset = 2;
        if (len === 126) {
          len = buf.readUInt16BE(2);
          offset = 4;
        }
        if (buf.length < offset + 4 + len) return;
        const mask = buf.subarray(offset, offset + 4);
        const payload = Buffer.from(buf.subarray(offset + 4, offset + 4 + len).map((b, i) => b ^ mask[i % 4]));
        buf = buf.subarray(offset + 4 + len);
        handle(JSON.parse(payload.toString()));
      }
    });
  }
} else if ((name === 'opencode' || name === 'kilo') && args[0] === 'serve') {
  const known = process.env.FAKE_OC_SESSION || 'ses_fake';
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString();
      log({ event: 'http', method: req.method, url: req.url, body });
      const url = req.url || '';
      if (req.method === 'POST' && (url === '/api/session' || url === '/session')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: known }));
        return;
      }
      if (req.method === 'GET' && (url === `/api/session/${known}` || url === `/session/${known}`)) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: known }));
        return;
      }
      if (req.method === 'POST' && /\/(prompt|message)$/.test(url)) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{}');
        return;
      }
      res.writeHead(404);
      res.end('no');
    });
  });
  server.listen(0, '127.0.0.1', () => {
    const addr = server.address();
    const port = addr && typeof addr === 'object' ? addr.port : 0;
    process.stdout.write(`opencode server listening on http://127.0.0.1:${port}\n`);
  });
} else if (isAcp() && process.env.FAKE_ACP_DIE === '1') {
  process.stderr.write('not logged in\n');
  process.exit(1);
} else if (isAcp() && process.env.FAKE_ACP_AUTH_HANG === '1') {
  process.stderr.write('authentication required\n');
  setInterval(() => {}, 1 << 30);
} else if (isAcp()) {
  let permId = 0;
  let pending = null;
  const rl = readline.createInterface({ input: process.stdin });
  let turns;
  let readsFailures = false;
  const finishPrompt = async (msg) => {
    const delay = Number(process.env.FAKE_ACP_DELAY_MS || 0);
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    if (process.env.FAKE_ACP_REJECT === '1') {
      // FAKE_ACP_REJECT_ERROR: the whole JSON-RPC error, as a harness that lost its connection sends it.
      send({ jsonrpc: '2.0', id: msg.id, error: process.env.FAKE_ACP_REJECT_ERROR ? JSON.parse(process.env.FAKE_ACP_REJECT_ERROR) : { code: -32000, message: 'rejected' } });
      return;
    }
    const text = (msg.params?.prompt ?? []).map((part) => part?.text ?? '').filter(Boolean).join('\n');
    const sessionId = msg.params?.sessionId;
    const chunk = (piece, kind = 'agent_message_chunk', messageId) =>
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId, update: { sessionUpdate: kind, messageId, content: { type: 'text', text: piece } } },
      });
    if (process.env.FAKE_ACP_AGENT === '1') {
      // A turn the way an agent does one: a remark, a tool call, then the final message.
      chunk('Looking into it.', 'agent_message_chunk', 'a1');
      const tool = (status) =>
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: { sessionId, update: { sessionUpdate: status ? 'tool_call_update' : 'tool_call', toolCallId: 'run-1', title: 'npm test', kind: 'execute', status: status ?? 'pending' } },
        });
      tool();
      // FAKE_ACP_LEAVE_MS: a command the agent left running in the background, for that long.
      if (process.env.FAKE_ACP_LEAVE_MS && !turns) spawn(process.execPath, ['-e', `setTimeout(() => {}, ${Number(process.env.FAKE_ACP_LEAVE_MS)})`, 'left-running'], { stdio: 'ignore' });
      tool('completed');
      // FAKE_ACP_HOLD_MS: a long turn, as an agent at work has.
      const hold = Number(process.env.FAKE_ACP_HOLD_MS || /hold:(\d+)/.exec(text)?.[1] || 0);
      if (hold > 0) await new Promise((resolve) => setTimeout(resolve, hold));
      // FAKE_ACP_NOTICE: the harness's own error as the last text of a turn that ends normally, as Antigravity's does.
      if (process.env.FAKE_ACP_NOTICE) {
        chunk(process.env.FAKE_ACP_NOTICE, 'agent_message_chunk', 'a2');
        send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
        return;
      }
      // FAKE_ACP_FAILURE: codex-acp's answer for a turn that failed, to a client that declared it reads them.
      if (process.env.FAKE_ACP_FAILURE && readsFailures) {
        const sessionFailure = { severity: 'error', title: process.env.FAKE_ACP_FAILURE };
        send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn', _meta: { jetbrains: { air: { version: 1, sessionFailure } } } } });
        return;
      }
      const turn = (turns = (turns ?? 0) + 1);
      chunk(`Final report ${turn}: `, 'agent_message_chunk', 'a2');
      chunk('all 12 auth tests pass.', 'agent_message_chunk', 'a2');
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
      return;
    }
    if (process.env.FAKE_ACP_TWO === '1') {
      chunk(text, 'agent_message_chunk', 'm0');
      chunk('one', 'agent_message_chunk', 'm1');
      chunk('two', 'agent_message_chunk', 'm2');
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
      return;
    }
    if (process.env.FAKE_ACP_TOOL_ECHO === '1') {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'call-1',
            title: 'shell',
            kind: 'execute',
            status: 'pending',
            content: { type: 'text', text },
          },
        },
      });
      const hold = Number(process.env.FAKE_ACP_HOLD_MS || 0);
      if (hold > 0) await new Promise((resolve) => setTimeout(resolve, hold));
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
      return;
    }
    if (process.env.FAKE_ACP_TOOL_FIRST === '1') {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: { sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'shell', kind: 'execute', status: 'pending' },
        },
      });
      const home = process.env.COPILOT_HOME || path.join(process.env.HOME || '', '.copilot');
      const file = path.join(home, 'session-state', String(sessionId), 'events.jsonl');
      if (process.env.FAKE_ACP_INITIAL_PROMPT === '1') {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.appendFileSync(file, JSON.stringify({ type: 'session.start', data: { initialPrompt: text } }) + '\n');
      }
      const proofDelay = Number(process.env.FAKE_ACP_EVENTS_AFTER_MS || 0);
      if (proofDelay > 0) {
        await new Promise((resolve) => setTimeout(resolve, proofDelay));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.appendFileSync(file, JSON.stringify({ type: 'user.message', content: text }) + '\n');
      }
      const hold = Number(process.env.FAKE_ACP_HOLD_MS || 0);
      if (hold > 0) await new Promise((resolve) => setTimeout(resolve, hold));
      chunk(text);
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
      return;
    }
    if (process.env.FAKE_ACP_SPLIT === '1') {
      chunk(text, 'agent_message_chunk', 'm0');
      chunk('Hello');
      chunk(' there');
    } else {
      chunk(text);
    }
    const hold = Number(process.env.FAKE_ACP_HOLD_MS || 0);
    if (hold > 0) await new Promise((resolve) => setTimeout(resolve, hold));
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  };
  rl.on('line', async (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    log({ event: 'acp', method: msg.method, id: msg.id, params: msg.params, result: msg.result });
    if (pending && msg.id === pending.permId && msg.method === undefined) {
      const outcome = msg.result?.outcome?.outcome;
      const prompt = pending.prompt;
      pending = null;
      if (outcome === 'selected') void finishPrompt(prompt);
      else send({ jsonrpc: '2.0', id: prompt.id, error: { code: -32000, message: 'permission rejected' } });
      return;
    }
    if (msg.method === 'initialize') {
      readsFailures = !!msg.params?.clientCapabilities?._meta?.jetbrains?.air?.capabilities?.includes('sessionFailure');
      // Copilot 1.0.105 advertises http and sse only. A stdio server on session/new is rejected.
      // FAKE_ACP_NO_STDIO makes any harness do the same, so a session/new injection fails the test.
      const noStdio = name === 'copilot' || process.env.FAKE_ACP_NO_STDIO === '1';
      const mcpCapabilities = noStdio ? { http: true, sse: true } : { stdio: true, http: true, sse: true };
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: 1,
          agentCapabilities: { mcpCapabilities, ...(process.env.FAKE_ACP_LOAD === '1' ? { loadSession: true } : {}), ...(process.env.FAKE_ACP_OPTIONS === '1' ? { sessionCapabilities: { options: {} } } : {}) },
          agentInfo: { name, version: '0' },
          ...(process.env.FAKE_ACP_STEERING === '1' ? { _meta: { steering: { supported: true } } } : {}),
        },
      });
    } else if (msg.method === 'session/options' && process.env.FAKE_ACP_OPTIONS === '1') {
      send({ jsonrpc: '2.0', id: msg.id, result: { configOptions: agentConfigOptions() } });
    } else if (msg.method === '_session/steering') {
      const text = (msg.params?.prompt ?? []).map((part) => part?.text ?? '').join('\n');
      log({ event: 'steer', text, running: openPrompts.size > 0, idle: msg.params?._meta?.steering?.idleBehavior });
      if (openPrompts.size === 0) {
        send({ jsonrpc: '2.0', id: msg.id, result: { outcome: 'promptRequired', reason: 'noRunningTurn' } });
      } else {
        if (process.env.FAKE_ACP_STEER_DROP !== '1') {
          fs.appendFileSync(rolloutOf(msg.params?.sessionId), JSON.stringify({ type: 'response_item', payload: { role: 'user', content: [{ type: 'input_text', text }] } }) + '\n');
        }
        send({ jsonrpc: '2.0', id: msg.id, result: { outcome: 'injected' } });
      }
    } else if (msg.method === 'session/new' || msg.method === 'session/load') {
      const noStdio = name === 'copilot' || process.env.FAKE_ACP_NO_STDIO === '1';
      if (noStdio) {
        for (const server of msg.params?.mcpServers ?? []) {
          const type = server?.type;
          if (type && type !== 'stdio' && type !== 'local') continue;
          const label = server?.name || 'mcp';
          log({ event: 'reject-mcp', name: label, type: type || 'stdio' });
          process.stderr.write(`[rust:acp::mcp_servers] Rejecting non-http/sse MCP server "${label}" from client\n`);
        }
      }
      if (msg.method === 'session/load') {
        log({ event: 'load', sessionId: msg.params?.sessionId, cwd: msg.params?.cwd });
        if (process.env.FAKE_ACP_LOAD_FAIL === '1') {
          send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'session not found' } });
        } else if (process.env.FAKE_ACP_AGENT === '1') {
          // codex-acp replays the saved conversation as updates, then answers with its settings and no session id.
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: { sessionId: msg.params?.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Replayed from the saved session.' } } },
          });
          send({ jsonrpc: '2.0', id: msg.id, result: { configOptions: agentConfigOptions() } });
        } else {
          send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: msg.params?.sessionId || 'sess-acp' } });
        }
      } else if (process.env.FAKE_ACP_AGENT === '1') {
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: { sessionId: process.env.FAKE_ACP_SESSION_ID || `sess-${process.pid}`, configOptions: agentConfigOptions() },
        });
      } else {
        const sessionId = process.env.FAKE_ACP_SESSION_ID || 'sess-acp';
        if (process.env.FAKE_ACP_STEERING === '1') {
          fs.mkdirSync(path.dirname(rolloutOf(sessionId)), { recursive: true });
          fs.writeFileSync(rolloutOf(sessionId), JSON.stringify({ type: 'session_meta', payload: { id: sessionId } }) + '\n');
        }
        send({ jsonrpc: '2.0', id: msg.id, result: { sessionId } });
      }
    } else if (msg.method === 'session/prompt') {
      openPrompts.add(msg.id);
      // FAKE_ACP_EXIT_ON_PROMPT: the harness dies on its own (a crash, a sign-out) with that exit code.
      if (process.env.FAKE_ACP_EXIT_ON_PROMPT) process.exit(Number(process.env.FAKE_ACP_EXIT_ON_PROMPT));
      if (process.env.FAKE_ACP_AUTH_LATE === '1') {
        process.stderr.write('authentication required\n');
        return;
      }
      if (process.env.FAKE_ACP_RPC_AUTH === '1') {
        send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'unauthorized' } });
        return;
      }
      const asked = (msg.params?.prompt ?? []).map((part) => part?.text ?? '').join('\n');
      if (asked.startsWith('telepathy permission review.')) {
        // A permission reviewer (src/agent/reviewer.ts): FAKE_REVIEW_VERDICT is its one-line answer.
        log({ event: 'review', disabled: process.env.TELEPATHY_DISABLED, mcpServers: undefined });
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: { sessionId: msg.params?.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: process.env.FAKE_REVIEW_VERDICT || 'ALLOW: a routine listing' } } },
        });
        send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
        return;
      }
      if (process.env.FAKE_ACP_PERMISSION === '1') {
        permId += 1;
        const id = 9000 + permId;
        pending = { permId: id, prompt: msg };
        // FAKE_ACP_PERMISSION_DELAY_MS: the turn works a while before it asks.
        const wait = Number(process.env.FAKE_ACP_PERMISSION_DELAY_MS || 0);
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
        send({
          jsonrpc: '2.0',
          id,
          method: 'session/request_permission',
          params: {
            sessionId: msg.params?.sessionId,
            options: [
              { optionId: 'allow-once', kind: 'allow_once', name: 'Allow once' },
              { optionId: 'reject', kind: 'reject_once', name: 'Reject' },
            ],
            toolCall: { toolCallId: 'tool-1', title: 'shell', kind: 'execute', rawInput: { command: process.env.FAKE_ACP_PERMISSION_COMMAND || 'ls' } },
          },
        });
        return;
      }
      void finishPrompt(msg);
    } else if (msg.id !== undefined && msg.method) {
      send({ jsonrpc: '2.0', id: msg.id, result: {} });
    }
  });
} else if ((name === 'agy' || name === 'antigravity') && args.includes('stream-json')) {
  const convIndex = args.indexOf('--conversation');
  const conversation = (convIndex >= 0 && args[convIndex + 1]) || process.env.FAKE_AGY_CONVERSATION || 'conv-fake-1';
  send({ event: 'init', conversation_id: conversation, init: { cwd: process.cwd(), tools: [], permission_mode: 'request-review' } });
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    log({ event: 'stdin', line });
    send({
      event: 'step_update',
      step_update: { conversation_id: conversation, state: 'DONE', step_type: 'agent_response', text_delta: 'ack' },
    });
    send({ event: 'result', result: { conversation_id: conversation, status: 'SUCCESS', response: 'ack\n', num_turns: 1 } });
  });
} else if (name === 'claude' && args.includes('stream-json')) {
  const session = process.env.FAKE_CLAUDE_SESSION || 'sess-claude-1';
  send({ type: 'system', subtype: 'init', session_id: session });
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    log({ event: 'stdin', line });
    send({ type: 'assistant', session_id: session, message: { content: [{ type: 'text', text: 'ack' }] } });
  });
} else if (args[0] === 'plugin' || args[0] === 'extensions' || args[0] === 'plugins' || args.includes('marketplace')) {
  // What a real update leaves on disk, so `telepathy update` sees the new version.
  if (name === 'codex' && args.includes('upgrade') && process.env.FAKE_CODEX_UPGRADE_TO) {
    fs.mkdirSync(path.join(process.env.CODEX_HOME, 'plugins', 'cache', 'telepathy', 'telepathy', process.env.FAKE_CODEX_UPGRADE_TO), { recursive: true });
  }
  if (name === 'opencode' && args[1] === 'add' && process.env.FAKE_OPENCODE_REINSTALL) {
    const dir = path.join(process.env.XDG_CACHE_HOME, 'opencode', 'npm', 'git-telepathy-fake', String(Date.now()), 'node_modules', 'telepathy');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'telepathy', version: process.env.FAKE_OPENCODE_REINSTALL }));
  }
  process.exit(0);
} else {
  const code = process.env.FAKE_EXIT_CODE;
  process.exit(code === undefined ? 0 : Number(code));
}

/** Config options the way current agents report them. FAKE_ACP_NO_AUTO leaves out an auto mode. */
function agentConfigOptions() {
  const modes = process.env.FAKE_ACP_NO_AUTO === '1' ? ['build', 'plan'] : ['default', 'plan', 'auto', 'yolo'];
  return [
    { id: 'mode', category: 'mode', currentValue: modes[0], options: modes.map((value) => ({ value, name: value })) },
    {
      id: 'model',
      category: 'model',
      currentValue: 'openai/gpt-5.4',
      options: ['openai/gpt-5.4', 'openai/gpt-5.5', 'anthropic/claude-opus-5-5'].map((value) => ({ value, name: value })),
    },
    { id: 'effort', category: 'thought_level', currentValue: 'default', options: ['low', 'high', 'max'].map((value) => ({ value })) },
  ];
}
