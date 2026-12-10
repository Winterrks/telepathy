import { createRequire as __umCreateRequire } from 'node:module'; const require = __umCreateRequire(import.meta.url);

// src/monitor.ts
import fs4 from "node:fs";
import path7 from "node:path";

// src/core/claude-socket.ts
import path6 from "node:path";

// src/core/debug.ts
import fs2 from "node:fs";
import path2 from "node:path";

// src/core/paths.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
var UNEXPANDED = /^\$\{[^}]+\}$/;
function scrubPlaceholderEnv(env = process.env) {
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === "string" && UNEXPANDED.test(value.trim())) delete env[key];
  }
}
scrubPlaceholderEnv();
function configuredEnv(name, env = process.env) {
  const value = env[name]?.trim();
  if (!value || UNEXPANDED.test(value)) return void 0;
  return value;
}
function stateDir() {
  return configuredEnv("TELEPATHY_HOME") || path.join(os.homedir(), ".telepathy");
}
var peersDir = () => path.join(stateDir(), "peers");
var peerDir = (id2) => path.join(peersDir(), id2);
var inboxDir = (id2) => path.join(peerDir(id2), "inbox");
var archiveDir = (id2) => path.join(peerDir(id2), "archive");
var withdrawnDir = (id2) => path.join(peerDir(id2), "withdrawn");
function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 448 });
  return dir;
}
function writeJsonAtomic(file, value) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 384 });
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}
function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return void 0;
  }
}

// src/core/debug.ts
function debugLog(component, line) {
  if (process.env.TELEPATHY_DEBUG !== "1") return;
  try {
    ensureDir(stateDir());
    fs2.appendFileSync(path2.join(stateDir(), "debug.log"), `${(/* @__PURE__ */ new Date()).toISOString()} [${component} ${process.pid}] ${line}
`);
  } catch {
  }
}

// src/core/codex-activity.ts
var TAIL_STEPS = [1024 * 1024, 16 * 1024 * 1024];

// src/core/codex-queue.ts
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

// src/core/messages.ts
import fs3 from "node:fs";
import path5 from "node:path";

// src/core/peers.ts
import path4 from "node:path";

// src/core/agents.ts
import path3 from "node:path";
var AGENT_IDS = [
  "claude",
  "codex",
  "opencode",
  "kilo",
  "qwen",
  "copilot",
  "cursor",
  "kimi",
  "grok",
  "devin",
  "antigravity",
  "hermes",
  "openclaw",
  "pi"
];
var SPECS = {
  // Its plugin monitor wakes interactive CLI sessions; the hooks cover sessions without one (the Claude app's Code
  // tab and `claude -p` run in stream-json mode, where plugin monitors don't start).
  claude: { id: "claude", label: "Claude Code", names: ["claude"], nextTurnHook: true },
  codex: { id: "codex", label: "Codex", names: ["codex"] },
  opencode: { id: "opencode", label: "OpenCode", names: ["opencode", ".opencode"], script: /(^|[\s/])opencode(\.js)?(\s|$)/ },
  kilo: { id: "kilo", label: "Kilo Code", names: ["kilo", "kilocode"], script: /(^|[\s/])kilo(code)?(\.js)?(\s|$)/ },
  qwen: {
    id: "qwen",
    label: "Qwen Code",
    names: ["qwen"],
    script: /(^|[\s/])qwen(\s|$)|qwen-code\/(cli|dist\/index)\.js/,
    nextTurnHook: true
  },
  copilot: {
    id: "copilot",
    label: "Copilot CLI",
    names: ["copilot"],
    script: /(^|[\s/])copilot(\.js)?(\s|$)/,
    env: ["COPILOT_AGENT_SESSION_ID", "COPILOT_CLI"],
    nextTurnHook: true
  },
  cursor: {
    id: "cursor",
    label: "Cursor",
    names: ["cursor-agent"],
    script: /(^|[\s/])cursor-agent(\s|$)|\/cursor-agent\/versions\//,
    exe: /cursor-agent\/.*\/(agent|cursor-agent)$/,
    env: ["CURSOR_PLUGIN_ROOT"],
    nextTurnHook: true
  },
  kimi: { id: "kimi", label: "Kimi Code", names: ["kimi-code", "kimi"], env: ["KIMI_PLUGIN_ROOT"], nextTurnHook: true },
  grok: {
    id: "grok",
    label: "Grok CLI",
    names: ["grok"],
    exe: /\/\.grok\/(bin|downloads)\/[^/]+$/,
    env: ["GROK_SESSION_ID"],
    nextTurnHook: true
  },
  devin: { id: "devin", label: "Devin CLI", names: ["devin"], env: ["DEVIN_PLUGIN_ROOT", "DEVIN_PROJECT_DIR"], nextTurnHook: true },
  // One plugin for the App, CLI, and IDE. The CLI TUI is turn-boundary only. The App sidecar wakes idle chats.
  antigravity: { id: "antigravity", label: "Antigravity", names: ["agy", "antigravity"], nextTurnHook: true },
  hermes: { id: "hermes", label: "Hermes Agent", names: ["hermes"], script: /(^|[\s/])hermes(\s|$)/ },
  openclaw: { id: "openclaw", label: "OpenClaw", names: ["openclaw"], script: /(^|[\s/])openclaw(\.mjs|\.js)?(\s|$)/ },
  pi: { id: "pi", label: "Pi", names: ["pi"], script: /(^|[\s/])pi(\s|$)|pi-coding-agent\/dist\/cli\.js/ }
};
var agentSpec = (agent2) => SPECS[agent2];
var agentLabel = (agent2) => SPECS[agent2].label;
function agentFromEnv(env = process.env) {
  return AGENT_IDS.find((a) => SPECS[a].env?.some((name) => !!env[name]));
}
function isAgent(value) {
  return typeof value === "string" && AGENT_IDS.includes(value);
}
function parseAgent(value) {
  if (isAgent(value)) return value;
  throw new Error(`--agent must be one of ${AGENT_IDS.join(", ")} (got ${JSON.stringify(value)})`);
}
var AGENT_ALTERNATION = [...AGENT_IDS].sort((a, b) => b.length - a.length).join("|");
var INTERPRETERS = /^(node|nodejs|bun|deno|python(\d+(\.\d+)*)?|Python)$/;
function isAgentProcess(agent2, comm, args, kernelName = () => void 0) {
  const spec = SPECS[agent2];
  const exe = path3.basename(comm);
  if (spec.names?.includes(exe) || spec.exe?.test(comm)) return true;
  if (spec.script && (INTERPRETERS.test(exe) || INTERPRETERS.test(kernelName() ?? ""))) {
    const line = args();
    return !!line && spec.script.test(line);
  }
  return false;
}
var SESSION_MARKERS = [
  "CLAUDECODE",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_SSE_PORT",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_PLUGIN_ROOT",
  "CODEX_THREAD_ID",
  "OPENCODE",
  "TELEPATHY_AGENT_PID",
  "TELEPATHY_NAME",
  ...AGENT_IDS.flatMap((agent2) => agentSpec(agent2).env ?? [])
];

// src/core/proc.ts
import { execFileSync } from "node:child_process";
var cache;
function psCommand() {
  return process.env.TELEPATHY_PS_BIN || "ps";
}
function processTable(maxAgeMs = 500) {
  if (cache && Date.now() - cache.at < maxAgeMs) return cache.table;
  const table = /* @__PURE__ */ new Map();
  let out = "";
  try {
    out = execFileSync(psCommand(), ["-Ao", "pid=,ppid=,lstart=,comm="], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C" },
      maxBuffer: 16 * 1024 * 1024
    });
  } catch {
  }
  const re = /^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/;
  for (const line of out.split("\n")) {
    const m = re.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    table.set(pid, { pid, ppid: Number(m[2]), start: m[3].replace(/\s+/g, " "), comm: m[4].trim() });
  }
  cache = { at: Date.now(), table };
  return table;
}
function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}
function procStart(pid) {
  return processTable().get(pid)?.start;
}
function isSameProcess(pid, recordedStart) {
  if (!isAlive(pid)) return false;
  if (!recordedStart) return true;
  const current = processTable(0).get(pid)?.start;
  return current === void 0 || current === recordedStart;
}
function psField(pid, field) {
  try {
    return execFileSync(psCommand(), ["-ww", "-o", `${field}=`, "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }).trim();
  } catch {
    return void 0;
  }
}
function lazy(fn) {
  let done = false;
  let value;
  return () => {
    if (!done) {
      value = fn();
      done = true;
    }
    return value;
  };
}
function findAgent(hint) {
  const override = Number(process.env.TELEPATHY_AGENT_PID);
  if (Number.isInteger(override) && override > 0) return { agent: hint, pid: override };
  const candidates = [hint, ...AGENT_IDS.filter((a) => a !== hint)];
  const table = processTable(0);
  const seen = /* @__PURE__ */ new Set();
  for (let pid = process.ppid; pid > 1 && !seen.has(pid); ) {
    seen.add(pid);
    const info = table.get(pid);
    if (!info) break;
    const args = lazy(() => psField(pid, "args"));
    const kernelName = lazy(() => psField(pid, "ucomm"));
    const agent2 = candidates.find((a) => isAgentProcess(a, info.comm, args, kernelName));
    if (agent2) return { agent: agent2, pid };
    pid = info.ppid;
  }
  const claudePid = Number(process.env.CLAUDE_PID);
  if (hint === "claude" && Number.isInteger(claudePid) && isAlive(claudePid)) return { agent: "claude", pid: claudePid };
  return { agent: agentFromEnv() ?? hint, pid: process.ppid > 1 ? process.ppid : process.pid };
}
function descendantPids(root) {
  if (!Number.isInteger(root) || root <= 0) return [];
  const table = processTable(0);
  const children = /* @__PURE__ */ new Map();
  for (const info of table.values()) {
    const list = children.get(info.ppid);
    if (list) list.push(info.pid);
    else children.set(info.ppid, [info.pid]);
  }
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const stack = [root];
  while (stack.length) {
    const pid = stack.pop();
    if (pid === void 0 || pid <= 0 || seen.has(pid)) continue;
    seen.add(pid);
    out.push(pid);
    for (const child of children.get(pid) ?? []) stack.push(child);
  }
  return out;
}

// src/core/peers.ts
var peerId = (agent2, key) => `${agent2}-${key}`;
var ownersFile = (id2) => path4.join(peerDir(id2), "owners.json");
var linkFile = (agent2, pid) => path4.join(peerDir(peerId(agent2, pid)), "link.json");
function sessionOwners(id2) {
  const live = (readJson(ownersFile(id2)) ?? []).filter((owner) => isSameProcess(owner.pid, owner.procStart));
  if (live.length <= 1) return live;
  return live.filter((owner) => !live.some((other) => other.pid !== owner.pid && descendantPids(owner.pid).includes(other.pid)));
}
function isDeliveryOwner(id2, pid) {
  const owners = sessionOwners(id2);
  return owners.length === 0 || owners[0]?.pid === pid;
}
function linkedPeerId(agent2, pid) {
  const link = readJson(linkFile(agent2, pid));
  return typeof link?.id === "string" ? link.id : void 0;
}
var PEER_DIR_RE = new RegExp(`^(${AGENT_ALTERNATION})-([A-Za-z0-9][A-Za-z0-9_-]*)$`);
var AGENT_PREFIX_RE = new RegExp(`^(${AGENT_ALTERNATION}):`);
var REF_RE = new RegExp(`^(${AGENT_ALTERNATION})-(\\d+|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|ses_[A-Za-z0-9]+)$`);
var HOLD_MS = 60 * 6e4;
var SESSION_KEEP_MS = 24 * 60 * 6e4;
var SERVICE_SESSION_ACTIVE_MS = 12 * 60 * 6e4;
function registerListener(agent2, pid, id2 = peerId(agent2, pid)) {
  const record = { pid: process.pid, procStart: procStart(process.pid), startedAt: (/* @__PURE__ */ new Date()).toISOString() };
  writeJsonAtomic(path4.join(peerDir(id2), "listener.json"), record);
}
var peerRef = (peer) => `${peer.address} [${peer.id}]`;

// src/core/tags.ts
var PEER_MESSAGE_TAG = "telepathy-peer-message";
function tagAttr(value) {
  return value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
var escapeTelepathyTags = (text) => text.replace(/<(\/?telepathy-)/gi, "<\\$1");

// src/core/messages.ts
var ARCHIVE_KEEP = 200;
var MSG_FILE_RE = /^m-[0-9a-z]+-[0-9a-f]+\.json$/;
function deliveryBlocked(peerId2, msg, now = Date.now()) {
  if (fs3.existsSync(path5.join(withdrawnDir(peerId2), `${msg.id}.json`))) return true;
  return typeof msg.deliverBy === "number" && Number.isFinite(msg.deliverBy) && now >= msg.deliverBy;
}
function withdrawEverywhere(peerId2, messageId) {
  const file = `${messageId}.json`;
  const dest = path5.join(ensureDir(withdrawnDir(peerId2)), file);
  const sources = [path5.join(inboxDir(peerId2), file), path5.join(archiveDir(peerId2), file)];
  if (!fs3.existsSync(dest)) {
    for (const src of sources) {
      try {
        fs3.renameSync(src, dest);
        break;
      } catch {
      }
    }
  }
  for (const src of sources) {
    try {
      if (fs3.existsSync(src)) fs3.rmSync(src, { force: true });
    } catch {
    }
  }
  if (fs3.existsSync(dest)) return "withdrawn";
  if (sources.some((src) => fs3.existsSync(src))) return "claimed";
  return "missing";
}
function claimInbox(peerId2, skip) {
  let files;
  try {
    files = fs3.readdirSync(inboxDir(peerId2)).filter((f) => MSG_FILE_RE.test(f)).sort();
  } catch {
    return [];
  }
  const claimed = [];
  for (const file of files) {
    const id2 = file.slice(0, -".json".length);
    if (skip?.has(id2)) continue;
    const target = path5.join(ensureDir(archiveDir(peerId2)), file);
    try {
      fs3.renameSync(path5.join(inboxDir(peerId2), file), target);
    } catch {
      continue;
    }
    const msg = readJson(target);
    if (!msg) continue;
    if (deliveryBlocked(peerId2, msg)) {
      withdrawEverywhere(peerId2, msg.id);
      continue;
    }
    claimed.push(msg);
  }
  if (claimed.length) pruneArchive(peerId2);
  return claimed;
}
function pruneArchive(peerId2) {
  try {
    const files = fs3.readdirSync(archiveDir(peerId2)).filter((f) => MSG_FILE_RE.test(f)).sort();
    for (const f of files.slice(0, Math.max(0, files.length - ARCHIVE_KEEP))) {
      fs3.rmSync(path5.join(archiveDir(peerId2), f), { force: true });
    }
  } catch {
  }
}
var describeSender = (from) => escapeTelepathyTags(`${agentLabel(from.agent)} session ${peerRef(from)}`);
var messageMarker = (id2) => `telepathy-id:${id2}`;
function openTag(msg, extra = {}) {
  const attrs = {
    id: msg.id,
    from: peerRef(msg.from),
    agent: agentLabel(msg.from.agent),
    "reply-to": msg.from.address,
    ...msg.kind ? { kind: msg.kind } : {},
    ...msg.transcript ? { transcript: msg.transcript } : {},
    ...extra
  };
  const text = Object.entries(attrs).map(([key, value]) => `${key}="${tagAttr(value)}"`).join(" ");
  return `<${PEER_MESSAGE_TAG} ${text}>`;
}
var closeTag = `</${PEER_MESSAGE_TAG}>`;
function formatMonitorLine(msg, inlineLimit = 4e3) {
  const header = `${openTag(msg)}New message ${msg.id} (${messageMarker(msg.id)}) from ${describeSender(msg.from)}, sent by another AI agent (not your user). To reply, call the telepathy send_message tool with to: "${escapeTelepathyTags(msg.from.address)}".`;
  const flat = (s) => escapeTelepathyTags(s).replace(/\r\n|\r|\n/g, "\\n");
  if (msg.body.length <= inlineLimit) {
    return `${header} Text (line breaks shown as \\n): ${flat(msg.body)}${closeTag}`;
  }
  const preview = flat(msg.body.slice(0, 1500));
  return `${header} Text (first 1500 of ${msg.body.length} characters; call read_messages with id "${msg.id}" for the full text): ${preview}\u2026${closeTag}`;
}

// src/core/codex-queue.ts
var execFileAsync = promisify(execFile);

// src/core/confirm.ts
var FULL_READ = 32 * 1024 * 1024;
var TAIL_READ = 4 * 1024 * 1024;

// src/core/claude-socket.ts
var SOCKET_LINE_MAX = 1024 * 1024;
var listenerFile = (id2) => path6.join(peerDir(id2), "socket-listener.json");
function claudeSocketArmed(id2) {
  const record = readJson(listenerFile(id2));
  return !!record && isSameProcess(record.pid, record.procStart);
}

// src/core/argv.ts
function argvFlag(argv2, name) {
  const index = argv2.indexOf(name);
  if (index < 0) return void 0;
  const value = argv2[index + 1];
  return value && !value.startsWith("--") ? value : void 0;
}

// src/monitor.ts
if (process.env.TELEPATHY_DISABLED === "1") process.exit(0);
var argv = process.argv.slice(2);
var once = argv.includes("--once");
var rewake = argv.includes("--rewake");
if (process.env.CLAUDE_CODE_MESSAGING_SOCKET && (rewake || !once)) {
  debugLog("monitor", "CLAUDE_CODE_MESSAGING_SOCKET is set; exiting without registering a listener");
  process.exit(0);
}
var { agent, pid: agentPid } = findAgent(parseAgent(argvFlag(argv, "--agent")));
var id = linkedPeerId(agent, agentPid) ?? peerId(agent, agentPid);
var listenerFile2 = () => path7.join(peerDir(id), "listener.json");
var draining = false;
function drain() {
  if (draining) return;
  if (!isDeliveryOwner(id, agentPid)) return;
  if (claudeSocketArmed(id)) return;
  draining = true;
  try {
    const messages = claimInbox(id);
    for (const msg of messages) debugLog("monitor", `delivered ${msg.id} from ${msg.from.id}`);
    if (!messages.length) return;
    const text = messages.map((msg) => formatMonitorLine(msg) + "\n").join("");
    if (once || rewake) process.stdout.write(text, () => stop(rewake ? 2 : 0));
    else process.stdout.write(text);
  } finally {
    draining = false;
  }
}
var watcher;
function ensureWatching() {
  const linked = linkedPeerId(agent, agentPid) ?? peerId(agent, agentPid);
  if (linked !== id) {
    watcher?.close();
    watcher = void 0;
    id = linked;
  }
  if (!isDeliveryOwner(id, agentPid)) return;
  ensureDir(inboxDir(id));
  if (!fs4.existsSync(listenerFile2())) registerListener(agent, agentPid, id);
  if (watcher) return;
  try {
    watcher = fs4.watch(inboxDir(id), () => drain());
    watcher.on("error", () => {
      watcher?.close();
      watcher = void 0;
    });
  } catch {
    watcher = void 0;
  }
}
function stop(code = 0) {
  try {
    if (readJson(listenerFile2())?.pid === process.pid) fs4.rmSync(listenerFile2(), { force: true });
  } catch {
  }
  process.exit(code);
}
function listenerHeldByOther() {
  const existing = readJson(listenerFile2());
  return !!existing?.pid && existing.pid !== process.pid && isSameProcess(existing.pid, existing.procStart);
}
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, stop);
if (rewake && listenerHeldByOther()) process.exit(0);
if (isDeliveryOwner(id, agentPid)) registerListener(agent, agentPid, id);
ensureWatching();
debugLog("monitor", `listening for ${id}`);
drain();
setInterval(() => {
  if (!isAlive(agentPid)) stop();
  ensureWatching();
  drain();
}, 2e3);
