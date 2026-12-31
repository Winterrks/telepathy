import { createRequire as __umCreateRequire } from 'node:module'; const require = __umCreateRequire(import.meta.url);

// src/sidecar.ts
import { spawn as spawn2 } from "node:child_process";
import fs6 from "node:fs";
import path7 from "node:path";
import { pathToFileURL } from "node:url";

// src/core/messages.ts
import fs2 from "node:fs";
import path3 from "node:path";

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
function envDurationMs(name, fallback, env = process.env) {
  const raw = env[name];
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return n;
}
function stateDir() {
  return configuredEnv("TELEPATHY_HOME") || path.join(os.homedir(), ".telepathy");
}
var peersDir = () => path.join(stateDir(), "peers");
var peerDir = (id) => path.join(peersDir(), id);
var inboxDir = (id) => path.join(peerDir(id), "inbox");
var archiveDir = (id) => path.join(peerDir(id), "archive");
var withdrawnDir = (id) => path.join(peerDir(id), "withdrawn");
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

// src/core/peers.ts
import path2 from "node:path";

// src/core/agents.ts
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
  "pi",
  // WorkBuddy first: its tasks also carry CodeBuddy's variables, because it runs CodeBuddy's engine.
  "workbuddy",
  "codebuddy",
  // MOSS's bots and sessions: registered by telepathy's MOSS plugin (src/moss/), never found by process.
  "moss"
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
  // Tencent's desktop app, international (`WorkBuddy AI.app`) and mainland (`WorkBuddy.app`). One Electron process
  // runs every task, so a session is a task, never a process.
  workbuddy: {
    id: "workbuddy",
    label: "WorkBuddy",
    exe: /\/WorkBuddy[^/]*\.app\/Contents\/MacOS\/[^/]+$/,
    env: ["WORKBUDDY_STARTUP_PID"],
    nextTurnHook: true
  },
  // Tencent's CLI. It was renamed from CodeBuddy Code in December 2026; its commands and folders kept the old name.
  codebuddy: {
    id: "codebuddy",
    label: "WorkBuddy Code (formerly CodeBuddy Code)",
    names: ["codebuddy", "codebuddy-code", "cbc"],
    script: /(^|[\s/])(codebuddy(-code)?|cbc)(\s|$)|\/codebuddy-code\/(bin|dist)\//,
    env: ["CODEBUDDY_PLUGIN_ROOT"],
    nextTurnHook: true
  },
  // No process, no variables: one engine runs every bot and session, and the plugin's host half registers them.
  moss: { id: "moss", label: "MOSS" },
  pi: { id: "pi", label: "Pi", names: ["pi"], script: /(^|[\s/])pi(\s|$)|pi-coding-agent\/dist\/cli\.js/ }
};
var agentSpec = (agent) => SPECS[agent];
var agentLabel = (agent) => SPECS[agent].label;
var AGENT_ALTERNATION = [...AGENT_IDS].sort((a, b) => b.length - a.length).join("|");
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
  "CODEBUDDY_SESSION_ID",
  "CODEBUDDY_PROJECT_DIR",
  ...AGENT_IDS.flatMap((agent) => agentSpec(agent).env ?? [])
];
function withoutSessionMarkers(env) {
  const out = { ...env };
  if (env.WORKBUDDY_STARTUP_PID) {
    for (const name of Object.keys(out)) if (/^(WORK|CODE)BUDDY_/.test(name)) delete out[name];
  }
  for (const name of SESSION_MARKERS) delete out[name];
  return out;
}

// src/core/version.ts
var VERSION = true ? "0.17.2" : "0.0.0-dev";

// src/core/proc.ts
import { execFileSync } from "node:child_process";
var cache;
var listing;
function psCommand() {
  return process.env.TELEPATHY_PS_BIN || "ps";
}
function processTable(maxAgeMs = 500) {
  if (listing) return listing;
  if (cache && Date.now() - cache.at < maxAgeMs) return cache.table;
  return scanProcesses();
}
function scanProcesses() {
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
var ownStart;
function procStart(pid) {
  if (pid === process.pid) return ownStart ??= processTable().get(pid)?.start;
  return processTable().get(pid)?.start;
}
function isSameProcess(pid, recordedStart) {
  if (!isAlive(pid)) return false;
  if (!recordedStart) return true;
  const current = (listing?.get(pid) ?? scanProcesses().get(pid))?.start;
  return current === void 0 || current === recordedStart;
}

// src/core/peers.ts
var peerId = (agent, key) => `${agent}-${key}`;
var PEER_DIR_RE = new RegExp(`^(${AGENT_ALTERNATION})-([A-Za-z0-9][A-Za-z0-9_-]*)$`);
var AGENT_PREFIX_RE = new RegExp(`^(${AGENT_ALTERNATION}):`);
var REF_RE = new RegExp(`^(${AGENT_ALTERNATION})-(\\d+|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|ses_[A-Za-z0-9]+)$`);
var HOLD_MS = 60 * 6e4;
var SESSION_KEEP_MS = 24 * 60 * 6e4;
var SERVICE_SESSION_ACTIVE_MS = 12 * 60 * 6e4;
function registerListener(agent, pid, id = peerId(agent, pid)) {
  const record = { pid: process.pid, procStart: procStart(process.pid), startedAt: (/* @__PURE__ */ new Date()).toISOString() };
  writeJsonAtomic(path2.join(peerDir(id), "listener.json"), record);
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
  if (fs2.existsSync(path3.join(withdrawnDir(peerId2), `${msg.id}.json`))) return true;
  return typeof msg.deliverBy === "number" && Number.isFinite(msg.deliverBy) && now >= msg.deliverBy;
}
function withdrawEverywhere(peerId2, messageId) {
  const file = `${messageId}.json`;
  const dest = path3.join(ensureDir(withdrawnDir(peerId2)), file);
  const sources = [path3.join(inboxDir(peerId2), file), path3.join(archiveDir(peerId2), file)];
  if (!fs2.existsSync(dest)) {
    for (const src of sources) {
      try {
        fs2.renameSync(src, dest);
        break;
      } catch {
      }
    }
  }
  for (const src of sources) {
    try {
      if (fs2.existsSync(src)) fs2.rmSync(src, { force: true });
    } catch {
    }
  }
  if (fs2.existsSync(dest)) return "withdrawn";
  if (sources.some((src) => fs2.existsSync(src))) return "claimed";
  return "missing";
}
function claimInbox(peerId2, skip) {
  let files;
  try {
    files = fs2.readdirSync(inboxDir(peerId2)).filter((f) => MSG_FILE_RE.test(f)).sort();
  } catch {
    return [];
  }
  const claimed = [];
  for (const file of files) {
    const id = file.slice(0, -".json".length);
    if (skip?.has(id)) continue;
    const target = path3.join(ensureDir(archiveDir(peerId2)), file);
    try {
      fs2.renameSync(path3.join(inboxDir(peerId2), file), target);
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
    const files = fs2.readdirSync(archiveDir(peerId2)).filter((f) => MSG_FILE_RE.test(f)).sort();
    for (const f of files.slice(0, Math.max(0, files.length - ARCHIVE_KEEP))) {
      fs2.rmSync(path3.join(archiveDir(peerId2), f), { force: true });
    }
  } catch {
  }
}
var describeSender = (from) => escapeTelepathyTags(`${agentLabel(from.agent)} session ${peerRef(from)}`);
var messageMarker = (id) => `telepathy-id:${id}`;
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
function hostedParent(id) {
  if (!id) return void 0;
  const parent = readJson(path3.join(peerDir(id), "hosted.json"))?.parent;
  return typeof parent === "string" && parent ? parent : void 0;
}
function formatAsUserTurn(msg, reply) {
  const toParent = !reply && hostedParent(msg.to?.id) === msg.from.address ? `Do not call send_message to reply to ${escapeTelepathyTags(msg.from.address)}: end your turn with your final report as your last message, and telepathy will deliver it.` : void 0;
  return [
    openTag(msg),
    `Message from ${describeSender(msg.from)}.`,
    messageMarker(msg.id),
    `It was sent by another AI agent through the telepathy plugin, not typed by your user. ` + (reply ?? toParent ?? `To reply, call the telepathy send_message tool with to: "${escapeTelepathyTags(msg.from.address)}".`),
    "",
    escapeTelepathyTags(msg.body),
    closeTag
  ].join("\n");
}

// src/web/runtime.ts
import crypto from "node:crypto";
import fs5 from "node:fs";
import path6 from "node:path";

// src/core/debug.ts
import fs3 from "node:fs";
import path4 from "node:path";
function debugLog(component, line) {
  if (process.env.TELEPATHY_DEBUG !== "1") return;
  try {
    ensureDir(stateDir());
    fs3.appendFileSync(path4.join(stateDir(), "debug.log"), `${(/* @__PURE__ */ new Date()).toISOString()} [${component} ${process.pid}] ${line}
`);
  } catch {
  }
}

// src/web/launch.ts
import { spawn } from "node:child_process";
import fs4 from "node:fs";
import path5 from "node:path";
import { fileURLToPath } from "node:url";

// src/mcp-env.ts
var FORWARDED_ENV = [
  "TELEPATHY_HOME",
  "TELEPATHY_AUTO_UPDATE",
  "TELEPATHY_WEB_AUTOSTART",
  "TELEPATHY_WEB_IDLE_MS",
  "TELEPATHY_NAME",
  "TELEPATHY_DEBUG",
  "TELEPATHY_CODEX_BIN",
  "TELEPATHY_LATEST_VERSION",
  "TELEPATHY_VERSION_URL",
  "TELEPATHY_CONFIRM_WAIT",
  "TELEPATHY_CONFIRM_ABORT_MS",
  "TELEPATHY_CONFIRM_GRACE_MS",
  "TELEPATHY_CONFIRM_POLL_MS",
  "TELEPATHY_WAKE_DEBOUNCE_MS",
  "TELEPATHY_WAKE_DEBOUNCE_MAX_MS",
  "TELEPATHY_TRANSCRIPT_DIR",
  "TELEPATHY_HOLD_REPOST_DELAY_MS",
  "TELEPATHY_MANAGED_SETTINGS_DIR",
  "TELEPATHY_SOCKET_WAIT_MS",
  "TELEPATHY_AUTO_UPDATE_ENTRY",
  "TELEPATHY_CODEX_PROCS",
  "TELEPATHY_PS_BIN",
  // Set for a session telepathy starts without itself (a permission reviewer): its plugin server stays out.
  "TELEPATHY_DISABLED",
  "CODEX_HOME"
];
var MCP_ENV_EXACT = /* @__PURE__ */ new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "COPILOT_HOME",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "XDG_RUNTIME_DIR",
  ...FORWARDED_ENV
]);
function mcpChildEnv(env) {
  const out = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== "string" || !value) continue;
    if (key.startsWith("TELEPATHY_") || MCP_ENV_EXACT.has(key)) out[key] = value;
  }
  return out;
}

// src/core/installs.ts
var versionParts = (v) => v.split(/[.-]/).map((n) => Number.parseInt(n, 10) || 0);
function isNewer(a, b) {
  const [x, y] = [versionParts(a), versionParts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return false;
}

// src/web/launch.ts
var webDir = () => path5.join(stateDir(), "web");
var webFile = () => path5.join(webDir(), "server.json");
var pauseFile = () => path5.join(webDir(), "paused.json");
var webPaused = () => fs4.existsSync(pauseFile());
var origin = (host) => `http://127.0.0.1:${host.port}`;
var delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function running() {
  const host = readJson(webFile());
  if (!host || !Number.isInteger(host.port) || host.port < 1 || host.port > 65535 || !/^[a-f0-9]{64}$/.test(host.key) || !isSameProcess(host.pid, host.procStart)) return void 0;
  return host;
}
function needsRefresh(host, automatic) {
  return !automatic && !!host.tracksOwners && VERSION !== "0.0.0-dev" && (!host.version || isNewer(VERSION, host.version));
}
function serverArgs() {
  const here = path5.dirname(fileURLToPath(import.meta.url));
  for (const file of [path5.join(here, "web.mjs"), path5.join(here, "main.ts")]) {
    if (fs4.existsSync(file)) return [file];
  }
  return [path5.resolve(process.argv[1]), "web-host"];
}
async function ensureWeb(automatic = false) {
  if (!automatic && webPaused()) fs4.rmSync(pauseFile(), { force: true });
  const lock = path5.join(ensureDir(webDir()), "launch");
  const deadline = Date.now() + 1e4;
  do {
    if (automatic && webPaused()) return;
    const current = running();
    if (current && !needsRefresh(current, automatic)) return current;
    try {
      fs4.mkdirSync(lock, { mode: 448 });
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      if (Date.now() - (fs4.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) > 15e3) {
        fs4.rmSync(lock, { recursive: true, force: true });
      }
      await delay(80);
      continue;
    }
    try {
      if (automatic && webPaused()) return;
      const other = running();
      if (other && !needsRefresh(other, automatic)) return other;
      const node = process.versions.bun ? "node" : process.execPath;
      const home = path5.resolve(stateDir());
      const env = mcpChildEnv(withoutSessionMarkers(process.env));
      env.TELEPATHY_HOME = home;
      delete env.TELEPATHY_WEB_UPGRADE_PID;
      if (other) env.TELEPATHY_WEB_UPGRADE_PID = String(other.pid);
      for (const name of ["CLAUDE_CONFIG_DIR", "OPENCODE_DB"]) {
        const value = process.env[name];
        if (value) env[name] = value;
      }
      const child = spawn(node, serverArgs(), {
        stdio: "ignore",
        detached: true,
        cwd: home,
        env
      });
      let failure;
      child.once("error", (err) => {
        failure = err;
      });
      child.unref();
      do {
        await delay(60);
        if (automatic && webPaused()) return;
        if (failure) throw failure;
        if (child.exitCode !== null || child.signalCode) throw new Error("The Telepathy web server could not start.");
        const host = running();
        if (host && host.pid !== other?.pid) return host;
      } while (Date.now() < deadline);
    } finally {
      fs4.rmSync(lock, { recursive: true, force: true });
    }
  } while (Date.now() < deadline);
  throw new Error("Timed out starting the Telepathy web server.");
}

// src/web/runtime.ts
var ownerDir = () => path6.join(webDir(), "owners");
function automaticWebEnabled() {
  return process.env.TELEPATHY_DISABLED !== "1" && !/^(?:0|off|false|no)$/i.test(configuredEnv("TELEPATHY_WEB_AUTOSTART") ?? "");
}
var registration;
function keepWebRunning() {
  if (!automaticWebEnabled()) return () => {
  };
  if (!registration) {
    const file = path6.join(ownerDir(), `${process.pid}-${crypto.randomUUID()}.json`);
    const owner = { pid: process.pid, start: procStart(process.pid) };
    let launching = false;
    let knownPid;
    let nextLegacyPing = 0;
    let closed = false;
    const check = () => {
      if (closed || launching) return;
      try {
        if (!fs5.existsSync(file)) writeJsonAtomic(file, owner);
        if (webPaused()) return;
        const host = readJson(webFile());
        if (host && host.pid === knownPid && isAlive(host.pid) && (host.tracksOwners || Date.now() < nextLegacyPing)) return;
        launching = true;
        void ensureWeb(true).then(async (web) => {
          knownPid = web?.pid;
          if (!web || web.tracksOwners || closed) return;
          const response = await fetch(origin(web) + "/api/ping", {
            method: "POST",
            headers: { authorization: `Bearer ${web.key}`, "content-type": "application/json" },
            body: "{}",
            redirect: "error",
            signal: AbortSignal.timeout(3e3)
          });
          await response.body?.cancel();
          if (response.ok) nextLegacyPing = Date.now() + Math.min(5 * 6e4, envDurationMs("TELEPATHY_WEB_IDLE_MS", 30 * 6e4) / 3);
        }).catch(() => debugLog("web", "dashboard startup failed, will retry")).finally(() => {
          launching = false;
        });
      } catch {
        debugLog("web", "dashboard state unavailable, will retry");
      }
    };
    const timer = setInterval(check, envDurationMs("TELEPATHY_WEB_CHECK_MS", 3e4)).unref();
    const close = () => {
      closed = true;
      clearInterval(timer);
      process.off("exit", close);
      try {
        fs5.unlinkSync(file);
      } catch {
      }
      registration = void 0;
    };
    registration = { users: 0, close };
    process.once("exit", close);
    check();
  }
  const current = registration;
  current.users++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--current.users === 0) current.close();
  };
}

// src/sidecar.ts
function appConversations() {
  let names = [];
  try {
    names = fs6.readdirSync(peersDir());
  } catch {
    return [];
  }
  const found = [];
  for (const name of names) {
    const session = readJson(path7.join(peersDir(), name, "session.json"));
    if (session?.agent !== "antigravity" || session.surface !== "app" || !session.sessionId) continue;
    found.push({ id: name, pid: session.pid, conversationId: session.sessionId });
  }
  return found;
}
function restoreClaimed(peerId2, messages) {
  for (const msg of messages) {
    if (deliveryBlocked(peerId2, msg)) {
      withdrawEverywhere(peerId2, msg.id);
      continue;
    }
    const dest = path7.join(ensureDir(inboxDir(peerId2)), `${msg.id}.json`);
    try {
      fs6.renameSync(path7.join(archiveDir(peerId2), `${msg.id}.json`), dest);
    } catch {
    }
    if (deliveryBlocked(peerId2, msg)) withdrawEverywhere(peerId2, msg.id);
  }
}
var SIDECAR_POLL_MS = 1e3;
var SIDECAR_BACKOFF_MAX_MS = 3e4;
function agentApiInvocation(env) {
  const exe = configuredEnv("ANTIGRAVITY_AGENTAPI_EXE", env);
  const command = exe || "agentapi";
  const base = path7.basename(command).toLowerCase();
  const wrapper = base === "agentapi" || base === "agentapi.exe";
  return { command, args: wrapper ? ["send-message"] : ["agentapi", "send-message"] };
}
function nextSidecarDelayMs(previousMs, failed) {
  if (!failed) return SIDECAR_POLL_MS;
  const base = Number.isFinite(previousMs) && previousMs > 0 ? previousMs : SIDECAR_POLL_MS;
  return Math.min(SIDECAR_BACKOFF_MAX_MS, Math.max(SIDECAR_POLL_MS * 2, base * 2));
}
function agentApiTimeoutMs(env = process.env) {
  return envDurationMs("TELEPATHY_AGENTAPI_TIMEOUT_MS", 3e4, env);
}
function killChild(child) {
  if (!child.pid || child.exitCode !== null) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
    }
  }
}
function agentApiSend(peerId2, conversationId, prompt, messages, env) {
  const launch = agentApiInvocation(env);
  const deadline = Math.min(Date.now() + agentApiTimeoutMs(env), ...messages.map((msg) => msg.deliverBy ?? Number.POSITIVE_INFINITY));
  return new Promise((resolve) => {
    const child = spawn2(launch.command, [...launch.args, conversationId, prompt], {
      env,
      stdio: "ignore",
      detached: true
    });
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearInterval(watch);
      resolve(ok);
    };
    const blocked = () => messages.some((msg) => deliveryBlocked(peerId2, msg)) || Date.now() >= deadline;
    const watch = setInterval(() => {
      if (!blocked()) return;
      killChild(child);
      finish(false);
    }, 50);
    child.on("error", () => {
      killChild(child);
      finish(false);
    });
    child.on("exit", (code) => finish(code === 0 && !messages.some((msg) => deliveryBlocked(peerId2, msg))));
  });
}
async function deliverConversation(peer, env) {
  registerListener("antigravity", peer.pid, peer.id);
  const messages = claimInbox(peer.id);
  if (!messages.length) return { sent: 0, failed: false };
  const prompt = messages.map((msg) => formatAsUserTurn(msg)).join("\n\n");
  const ok = await agentApiSend(peer.id, peer.conversationId, prompt, messages, env);
  const blocked = messages.filter((msg) => deliveryBlocked(peer.id, msg));
  for (const msg of blocked) withdrawEverywhere(peer.id, msg.id);
  if (!ok) {
    restoreClaimed(peer.id, messages.filter((msg) => !deliveryBlocked(peer.id, msg)));
    return { sent: 0, failed: true };
  }
  return { sent: messages.length - blocked.length, failed: false };
}
var inflight = /* @__PURE__ */ new Map();
var retryNotBefore = /* @__PURE__ */ new Map();
var retryDelay = /* @__PURE__ */ new Map();
function noteDelivery(peerId2, result) {
  if (!result.failed) {
    retryDelay.set(peerId2, SIDECAR_POLL_MS);
    retryNotBefore.delete(peerId2);
    return;
  }
  const next = nextSidecarDelayMs(retryDelay.get(peerId2) ?? SIDECAR_POLL_MS, true);
  retryDelay.set(peerId2, next);
  retryNotBefore.set(peerId2, Date.now() + next);
}
async function pollSidecar(env = process.env, respectBackoff = false) {
  const now = Date.now();
  const started = [];
  for (const peer of appConversations()) {
    if (inflight.has(peer.id)) continue;
    if (respectBackoff && (retryNotBefore.get(peer.id) ?? 0) > now) continue;
    const job = deliverConversation(peer, env).then((result) => {
      noteDelivery(peer.id, result);
      return result;
    });
    const tracked = job.finally(() => {
      if (inflight.get(peer.id) === tracked) inflight.delete(peer.id);
    });
    inflight.set(peer.id, tracked);
    started.push(tracked);
  }
  const results = await Promise.all(started);
  return {
    sent: results.reduce((sum, result) => sum + result.sent, 0),
    failed: results.some((result) => result.failed)
  };
}
async function main() {
  keepWebRunning();
  for (; ; ) {
    void pollSidecar(process.env, true).catch(() => {
    });
    await new Promise((resolve) => setTimeout(resolve, SIDECAR_POLL_MS));
  }
}
var entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(path7.resolve(entry)).href) {
  void main();
}
export {
  agentApiInvocation,
  agentApiTimeoutMs,
  nextSidecarDelayMs,
  pollSidecar
};
