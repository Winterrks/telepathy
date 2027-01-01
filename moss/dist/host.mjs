import { createRequire as __umCreateRequire } from 'node:module'; const require = __umCreateRequire(import.meta.url);

// src/moss/host.ts
import fs8 from "node:fs";
import path9 from "node:path";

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

// src/core/messages.ts
import fs6 from "node:fs";
import path6 from "node:path";

// src/core/peers.ts
import { createHash } from "node:crypto";
import fs5 from "node:fs";
import os2 from "node:os";
import path5 from "node:path";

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

// src/core/moss.ts
import path3 from "node:path";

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
function noteOwnStart(start2) {
  ownStart = start2;
}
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
var IDENTITY_MS = 3e4;
function isStillSameProcess(pid, recordedStart) {
  if (!isAlive(pid)) return false;
  if (!recordedStart) return true;
  if (!listing && cache && Date.now() - cache.at < IDENTITY_MS && cache.table.get(pid)?.start === recordedStart) return true;
  return isSameProcess(pid, recordedStart);
}
var commandLine = (pid) => psField(pid, "args");
var argsCache;
function commandLines(maxAgeMs = 500) {
  if (argsCache && Date.now() - argsCache.at < maxAgeMs) return argsCache.table;
  const table = /* @__PURE__ */ new Map();
  let out = "";
  try {
    out = execFileSync(psCommand(), ["-ww", "-Ao", "pid=,args="], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C" },
      maxBuffer: 16 * 1024 * 1024
    });
  } catch {
  }
  for (const line of out.split("\n")) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!match) continue;
    table.set(Number(match[1]), match[2].trim());
  }
  argsCache = { at: Date.now(), table };
  return table;
}
function psField(pid, field) {
  try {
    return execFileSync(psCommand(), ["-ww", "-o", `${field}=`, "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }).trim();
  } catch {
    return void 0;
  }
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

// src/core/moss.ts
var mossRecordFile = (id) => path3.join(peerDir(id), "moss.json");
var mossRecord = (id) => readJson(mossRecordFile(id));
var mossEngineFile = () => path3.join(stateDir(), "moss-engine.json");

// src/core/codex-launch.ts
import { execFileSync as execFileSync2 } from "node:child_process";
import fs3 from "node:fs";
var VALUE_FLAGS = /* @__PURE__ */ new Set([
  "-c",
  "--config",
  "-m",
  "--model",
  "-p",
  "--profile",
  "-i",
  "--image",
  "-a",
  "--ask-for-approval",
  "--sandbox",
  "-s",
  "-C",
  "--cd",
  "--add-dir",
  "--enable",
  "--disable",
  "--remote",
  "--output-schema"
]);
var SUBCOMMAND = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
var APP_BUNDLE = /\.app(?:\/|\s|$)/;
var INTERPRETERS = /* @__PURE__ */ new Set(["node", "nodejs", "bun", "deno", "python", "python3", "bash", "sh", "zsh", "env"]);
var THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function tokenize(command) {
  const tokens = [];
  for (const match of command.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) {
    tokens.push(match[1] ?? match[2] ?? match[3] ?? "");
  }
  return tokens;
}
function binName(token) {
  const base = token.split(/[/\\]/).pop() ?? token;
  return base.replace(/\.(js|mjs|cjs|exe)$/i, "");
}
function codexArgv(command) {
  const tokens = tokenize(command);
  let i = 0;
  while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i] ?? "")) i++;
  const exe = tokens[i];
  if (!exe) return void 0;
  if (binName(exe) === "codex") return tokens.slice(i + 1);
  if (!INTERPRETERS.has(binName(exe))) return void 0;
  const script = tokens[i + 1];
  if (!script || script.startsWith("-") || binName(script) !== "codex") return void 0;
  return tokens.slice(i + 2);
}
function codexPositionals(command) {
  const argv = codexArgv(command);
  if (!argv) return void 0;
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] ?? "";
    if (token === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith("-")) {
      const name = token.split("=")[0] ?? token;
      if (!token.includes("=") && VALUE_FLAGS.has(name)) i++;
      continue;
    }
    positional.push(token);
  }
  return positional;
}
function isCodexExecCommand(command) {
  const sub = codexPositionals(command)?.[0];
  return sub === "exec" || sub === "e";
}
function codexTuiLaunch(command) {
  const positional = codexPositionals(command);
  if (!positional) return void 0;
  const sub = positional[0];
  if (!sub) return {};
  if (sub === "resume") {
    const threadId = positional.slice(1).find((token) => THREAD_ID.test(token));
    return threadId ? { threadId } : {};
  }
  if (sub === "fork") return {};
  if (SUBCOMMAND.test(sub)) return void 0;
  return {};
}
function parentIsAppBundle(parent) {
  return !!parent && APP_BUNDLE.test(parent);
}
function parentCommandOf(pid, table, lines) {
  const ppid = table.get(pid)?.ppid;
  if (!ppid) return void 0;
  const args = lines.get(ppid);
  const comm = table.get(ppid)?.comm;
  return [args, comm].filter((part) => !!part).join("\n") || void 0;
}
function procEnvironHome(pid) {
  try {
    const raw = fs3.readFileSync(`/proc/${pid}/environ`);
    for (const entry of raw.toString("utf8").split("\0")) {
      if (!entry.startsWith("CODEX_HOME=")) continue;
      const home = entry.slice("CODEX_HOME=".length);
      return { home: home || void 0 };
    }
    return {};
  } catch {
    return void 0;
  }
}
function codexHomes(pids) {
  const homes = /* @__PURE__ */ new Map();
  const missing = [];
  for (const pid of pids) {
    const fromProc = procEnvironHome(pid);
    if (!fromProc) {
      missing.push(pid);
      continue;
    }
    if (fromProc.home) homes.set(pid, fromProc.home);
  }
  if (!missing.length) return homes;
  try {
    const out = execFileSync2(psCommand(), ["-ww", "-p", missing.join(","), "-E", "-o", "pid=,command="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, LC_ALL: "C" }
    });
    for (const line of out.split("\n")) {
      const match = /^\s*(\d+)\s+(.*)$/.exec(line);
      if (!match) continue;
      const home = /(?:^|\s)CODEX_HOME=(\S*)/.exec(match[2] ?? "");
      if (home?.[1]) homes.set(Number(match[1]), home[1]);
    }
  } catch {
  }
  return homes;
}
function processCwd(pid) {
  try {
    const cwd = fs3.readlinkSync(`/proc/${pid}/cwd`);
    if (cwd) return cwd;
  } catch {
  }
  try {
    const out = execFileSync2("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    });
    const line = out.split("\n").find((entry) => entry.startsWith("n") && entry.length > 1);
    return line?.slice(1);
  } catch {
    return void 0;
  }
}
function acceptTui(args, parent) {
  return !!codexTuiLaunch(args) && !parentIsAppBundle(parent);
}
function interpreterWrapper(command) {
  const tokens = tokenize(command);
  let i = 0;
  while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i] ?? "")) i++;
  const exe = tokens[i];
  return !!exe && INTERPRETERS.has(binName(exe));
}
function descendsFrom(pid, ancestor, ppidOf) {
  let current = ppidOf(pid);
  for (let hop = 0; hop < 16 && current; hop++) {
    if (current === ancestor) return true;
    current = ppidOf(current);
  }
  return false;
}
function dedupeCodexTuiProcs(procs, ppidOf) {
  const drop = /* @__PURE__ */ new Set();
  const wrappersOf = /* @__PURE__ */ new Map();
  for (const proc of procs) {
    if (!interpreterWrapper(proc.args)) continue;
    const descendants = procs.filter((other) => other.pid !== proc.pid && descendsFrom(other.pid, proc.pid, ppidOf));
    if (!descendants.length) continue;
    drop.add(proc.pid);
    for (const other of descendants) {
      const list = wrappersOf.get(other.pid) ?? [];
      if (!list.includes(proc.pid)) list.push(proc.pid);
      wrappersOf.set(other.pid, list);
    }
  }
  return procs.filter((proc) => !drop.has(proc.pid)).map((proc) => {
    const wrapperPids = wrappersOf.get(proc.pid);
    return wrapperPids?.length ? { ...proc, wrapperPids } : proc;
  });
}
function procsFromOverride(file) {
  try {
    const parsed = JSON.parse(fs3.readFileSync(file, "utf8"));
    if (!Array.isArray(parsed)) return [];
    const procs = [];
    for (const row of parsed) {
      if (!row || typeof row !== "object") continue;
      const rec = row;
      if (typeof rec.pid !== "number" || typeof rec.args !== "string") continue;
      const parent = typeof rec.parent === "string" ? rec.parent : void 0;
      const codexHome = typeof rec.codexHome === "string" && rec.codexHome ? rec.codexHome : void 0;
      if (!acceptTui(rec.args, parent)) continue;
      procs.push({
        pid: rec.pid,
        args: rec.args,
        cwd: typeof rec.cwd === "string" ? rec.cwd : void 0,
        start: typeof rec.start === "string" ? rec.start : void 0,
        codexHome,
        ppid: typeof rec.ppid === "number" ? rec.ppid : void 0
      });
    }
    const ppid = new Map(procs.map((proc) => [proc.pid, proc.ppid]));
    return dedupeCodexTuiProcs(procs, (pid) => ppid.get(pid));
  } catch {
    return [];
  }
}
var liveCache;
function codexTuiProcesses() {
  const override = process.env.TELEPATHY_CODEX_PROCS;
  if (override) return procsFromOverride(override);
  if (liveCache && Date.now() - liveCache.at < 500) return liveCache.procs;
  const lines = commandLines();
  const table = processTable();
  const candidates = [];
  for (const [pid, args] of lines) {
    if (!codexTuiLaunch(args)) continue;
    if (parentIsAppBundle(parentCommandOf(pid, table, lines))) continue;
    candidates.push({ pid, args });
  }
  const homes = codexHomes(candidates.map((candidate) => candidate.pid));
  const procs = dedupeCodexTuiProcs(
    candidates.map((candidate) => ({
      pid: candidate.pid,
      args: candidate.args,
      start: table.get(candidate.pid)?.start,
      codexHome: homes.get(candidate.pid)
    })),
    (pid) => table.get(pid)?.ppid
  );
  liveCache = { at: Date.now(), procs };
  return procs;
}

// src/core/codex-threads.ts
import { execFileSync as execFileSync3 } from "node:child_process";
import fs4 from "node:fs";
import path4 from "node:path";
var locksDir = (codexHome) => path4.join(codexHome, "thread-writer-locks");
var cache2;
function heldLocks(dir, maxAgeMs = 1e3) {
  let files;
  try {
    files = fs4.readdirSync(dir).filter((f) => f.endsWith(".lock") && !f.startsWith("."));
  } catch {
    return void 0;
  }
  const key = `${dir}
${files.sort().join("\n")}`;
  if (cache2 && cache2.key === key && Date.now() - cache2.at < maxAgeMs) return cache2.held;
  let held;
  try {
    if (!files.length) {
      held = /* @__PURE__ */ new Set();
    } else {
      let out;
      try {
        out = execFileSync3("lsof", ["-F", "n", "--", ...files], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      } catch (err) {
        const e = err;
        if (e.code === "ENOENT" || e.status !== 1) throw err;
        out = e.stdout ?? "";
      }
      held = new Set(
        out.split("\n").filter((l) => l.startsWith("n")).map((l) => path4.basename(l.slice(1)).replace(/\.lock$/, ""))
      );
    }
  } catch {
    held = void 0;
  }
  cache2 = { at: Date.now(), key, held };
  return held;
}
function codexThreadLoaded(codexHome, threadId) {
  const dir = locksDir(codexHome);
  if (!fs4.existsSync(dir)) return void 0;
  if (!fs4.existsSync(path4.join(dir, `${threadId}.lock`))) return false;
  return heldLocks(dir)?.has(threadId) ?? true;
}

// src/core/peers.ts
var peerId = (agent, key) => `${agent}-${key}`;
var sessionKey = (_agent, pid, sessionId) => sessionToken(sessionId) ?? pid;
function sessionToken(sessionId) {
  const trimmed = sessionId?.trim();
  if (!trimmed || trimmed.length > 180) return void 0;
  const safe = trimmed.replace(/[^A-Za-z0-9_-]/g, "_");
  return /^[A-Za-z0-9]/.test(safe) ? safe : void 0;
}
var sessionPeerId = (agent, pid, sessionId) => peerId(agent, sessionKey(agent, pid, sessionId));
var ownersFile = (id) => path5.join(peerDir(id), "owners.json");
var linkFile = (agent, pid) => path5.join(peerDir(peerId(agent, pid)), "link.json");
var rememberedFile = (agent, sessionId) => path5.join(stateDir(), "identities", agent, `${sessionToken(sessionId)}.json`);
function sessionOwners(id) {
  const live = (readJson(ownersFile(id)) ?? []).filter((owner) => isStillSameProcess(owner.pid, owner.procStart));
  if (live.length <= 1) return live;
  return live.filter((owner) => !live.some((other) => other.pid !== owner.pid && descendantPids(owner.pid).includes(other.pid)));
}
function claimSessionOwner(id, pid) {
  const owners = sessionOwners(id);
  if (!owners.some((owner) => owner.pid === pid)) {
    const ancestor = owners.findIndex((owner) => owner.pid !== pid && descendantPids(owner.pid).includes(pid));
    if (ancestor >= 0) {
      owners[ancestor] = { pid, procStart: procStart(pid), at: owners[ancestor].at };
      writeJsonAtomic(ownersFile(id), owners);
      return owners[0]?.pid === pid;
    }
    const descendant = owners.find((owner) => owner.pid !== pid && descendantPids(pid).includes(owner.pid));
    if (descendant) return owners[0]?.pid === descendant.pid;
    owners.push({ pid, procStart: procStart(pid), at: (/* @__PURE__ */ new Date()).toISOString() });
    owners.sort((a, b) => a.at.localeCompare(b.at));
    writeJsonAtomic(ownersFile(id), owners);
  }
  return owners[0]?.pid === pid;
}
function focusSessionOwner(id, pid) {
  const record = { pid, procStart: procStart(pid), at: (/* @__PURE__ */ new Date()).toISOString() };
  writeJsonAtomic(ownersFile(id), [record]);
  const session = readSession(id);
  if (!session || session.pid === pid) return;
  writeJsonAtomic(path5.join(peerDir(id), "session.json"), { ...session, pid, procStart: record.procStart });
}
function keepSessionName(agent, sessionId, name) {
  return rememberName(agent, sessionId, name);
}
function renameSession(agent, sessionId, name) {
  if (sessionToken(sessionId)) writeJsonAtomic(rememberedFile(agent, sessionId), { name });
}
function rememberName(agent, sessionId, generated) {
  const token = sessionToken(sessionId);
  if (!token) return generated;
  const file = rememberedFile(agent, sessionId);
  const existing = readJson(file);
  if (existing?.name) return existing.name;
  writeJsonAtomic(file, { name: generated });
  return generated;
}
function rememberedName(agent, sessionId) {
  if (!sessionId || !sessionToken(sessionId)) return void 0;
  return readJson(rememberedFile(agent, sessionId))?.name;
}
var PEER_DIR_RE = new RegExp(`^(${AGENT_ALTERNATION})-([A-Za-z0-9][A-Za-z0-9_-]*)$`);
var AGENT_PREFIX_RE = new RegExp(`^(${AGENT_ALTERNATION}):`);
var REF_RE = new RegExp(`^(${AGENT_ALTERNATION})-(\\d+|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|ses_[A-Za-z0-9]+)$`);
var defaultCodexHome = () => configuredEnv("CODEX_HOME") || path5.join(os2.homedir(), ".codex");
var claudeConfigDir = () => process.env.CLAUDE_CONFIG_DIR || path5.join(os2.homedir(), ".claude");
function registerSession(agent, pid, fields, id = sessionPeerId(agent, pid, fields.sessionId)) {
  const file = path5.join(peerDir(id), "session.json");
  const previous = readJson(file);
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const owner = fields.sessionId ? claimSessionOwner(id, pid) : true;
  const primary = fields.sessionId ? sessionOwners(id)[0] : void 0;
  const record = {
    agent,
    pid: primary?.pid ?? pid,
    procStart: primary?.procStart ?? procStart(pid),
    ...fields,
    startedAt: previous?.sessionId === fields.sessionId && previous?.startedAt || now,
    updatedAt: now,
    surface: fields.surface ?? previous?.surface,
    transcriptPath: fields.transcriptPath ?? previous?.transcriptPath
  };
  if (previous?.exitedAt) dropInboxAfter(id, previous.exitedAt);
  writeJsonAtomic(file, record);
  if (fields.sessionId && sessionToken(fields.sessionId)) {
    const key = sessionToken(fields.sessionId);
    const carried = agent === "codex" ? carryLaunchedCodexName(fields.sessionId) : void 0;
    rememberName(agent, fields.sessionId, carried ?? displayName(agent, pid, key, fields.cwd ?? previous?.cwd));
    if (peerId(agent, pid) !== id) {
      writeJsonAtomic(linkFile(agent, pid), { id });
      if (owner) moveInbox(peerId(agent, pid), id);
    }
    adoptHeldMessages(agent, id, fields.sessionId);
  }
  return record;
}
function notePeerExit(id, at = (/* @__PURE__ */ new Date()).toISOString()) {
  const session = readSession(id);
  if (!session || session.exitedAt) return;
  writeJsonAtomic(path5.join(peerDir(id), "session.json"), { ...session, exitedAt: at });
}
function dropInboxAfter(id, exitedAt) {
  const cutoff = Date.parse(exitedAt);
  if (Number.isNaN(cutoff)) return;
  let files = [];
  try {
    files = fs5.readdirSync(inboxDir(id));
  } catch {
    return;
  }
  for (const file of files) {
    const msg = readJson(path5.join(inboxDir(id), file));
    const sent = Date.parse(msg?.sentAt ?? "");
    if (Number.isNaN(sent) || sent <= cutoff) continue;
    try {
      fs5.rmSync(path5.join(inboxDir(id), file), { force: true });
    } catch {
    }
  }
}
function moveInbox(fromId, toId) {
  if (fromId === toId) return;
  let files = [];
  try {
    files = fs5.readdirSync(inboxDir(fromId));
  } catch {
    return;
  }
  for (const file of files) {
    try {
      fs5.renameSync(path5.join(inboxDir(fromId), file), path5.join(ensureDir(inboxDir(toId)), file));
    } catch {
    }
  }
}
var HOLD_MS = 60 * 6e4;
var SESSION_KEEP_MS = 24 * 60 * 6e4;
var SERVICE_SESSION_ACTIVE_MS = 12 * 60 * 6e4;
function lastActivity(id) {
  const times = [readSession(id)?.updatedAt, readJson(path5.join(peerDir(id), "status.json"))?.at];
  return Math.max(...times.map((t) => Date.parse(t ?? "")).filter((t) => !Number.isNaN(t)), 0);
}
function adoptHeldMessages(agent, selfId, sessionId) {
  let names;
  try {
    names = fs5.readdirSync(peersDir());
  } catch {
    return;
  }
  for (const name of names) {
    if (name === selfId || !name.startsWith(`${agent}-`)) continue;
    const old = readJson(path5.join(peerDir(name), "session.json"));
    if (old?.agent !== agent || old.sessionId !== sessionId || isPeerAlive(readPeer(name))) continue;
    let files = [];
    try {
      files = fs5.readdirSync(inboxDir(name));
    } catch {
    }
    for (const file of files) {
      try {
        fs5.renameSync(path5.join(inboxDir(name), file), path5.join(ensureDir(inboxDir(selfId)), file));
      } catch {
      }
    }
    fs5.rmSync(peerDir(name), { recursive: true, force: true });
  }
}
function registerListener(agent, pid, id = peerId(agent, pid)) {
  const record = { pid: process.pid, procStart: procStart(process.pid), startedAt: (/* @__PURE__ */ new Date()).toISOString() };
  writeJsonAtomic(path5.join(peerDir(id), "listener.json"), record);
}
function clearListener(id) {
  const file = path5.join(peerDir(id), "listener.json");
  try {
    if (readJson(file)?.pid === process.pid) fs5.rmSync(file, { force: true });
  } catch {
  }
}
function configuredStableName(explicit) {
  const raw = explicit?.trim() || configuredEnv("TELEPATHY_NAME");
  if (!raw) return void 0;
  return slugify(raw) || void 0;
}
function registerStableName(agent, id, explicit) {
  const name = configuredStableName(explicit);
  if (!name) {
    const file = path5.join(peerDir(id), "identity.json");
    if (readJson(file)?.name === "mcp") fs5.rmSync(file, { force: true });
    return;
  }
  writeJsonAtomic(path5.join(peerDir(id), "identity.json"), { name, pid: process.pid, at: (/* @__PURE__ */ new Date()).toISOString() });
  adoptStableInbox(agent, id, name);
}
function adoptStableInbox(agent, selfId, stableName) {
  let names;
  try {
    names = fs5.readdirSync(peersDir());
  } catch {
    return;
  }
  for (const name of names) {
    if (name === selfId || !name.startsWith(`${agent}-`)) continue;
    const ident = readJson(path5.join(peerDir(name), "identity.json"));
    if (ident?.name !== stableName || isPeerAlive(readPeer(name))) continue;
    let files = [];
    try {
      files = fs5.readdirSync(inboxDir(name));
    } catch {
      continue;
    }
    for (const file of files) {
      try {
        fs5.renameSync(path5.join(inboxDir(name), file), path5.join(ensureDir(inboxDir(selfId)), file));
      } catch {
      }
    }
  }
}
function readSession(id) {
  return readJson(path5.join(peerDir(id), "session.json"));
}
function slugify(value) {
  return value.normalize("NFKD").replace(new RegExp("(\\p{Script=Latin})\\p{M}+", "gu"), "$1").normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 40).replace(/[-.]+$/g, "");
}
function claudeSessionName(pid) {
  const record = readJson(path5.join(claudeConfigDir(), "sessions", `${pid}.json`));
  return typeof record?.name === "string" && record.name ? record.name : void 0;
}
function codexThreadName(codexHome, sessionId) {
  if (!sessionId) return void 0;
  let text;
  try {
    text = fs5.readFileSync(path5.join(codexHome, "session_index.jsonl"), "utf8");
  } catch {
    return void 0;
  }
  let name;
  for (const line of text.split("\n")) {
    if (!line.includes(sessionId)) continue;
    try {
      const entry = JSON.parse(line);
      if (entry.id === sessionId && entry.thread_name) name = entry.thread_name;
    } catch {
    }
  }
  return name;
}
var nameSuffix = (agent, key) => agent[0] + createHash("sha1").update(String(key)).digest("hex").slice(0, 2);
function displayName(agent, pid, key, cwd) {
  const folder = cwd ? slugify(path5.basename(cwd)) : "";
  if (agent === "claude") return claudeSessionName(pid) || folder || `session-${pid}`;
  const k = /^\d+$/.test(key) ? Number(key) : key;
  return folder ? `${folder}-${nameSuffix(agent, k)}` : `session-${key}`;
}
var isSessionKeyed = (peer) => {
  const token = sessionToken(peer.sessionId);
  return !!token && peer.id === peerId(peer.agent, token);
};
var isThreadKeyed = (peer) => peer.agent === "codex" && isSessionKeyed(peer);
function hostedSupervisorAlive(peer) {
  const rec = readJson(path5.join(peerDir(peer.id), "hosted.json"));
  return !!rec && typeof rec.pid === "number" && isStillSameProcess(rec.pid, rec.procStart);
}
function codexExecAlive(peer) {
  const session = readSession(peer.id);
  if (!session || session.source !== "hook" && session.source !== "meta") return false;
  const owners = sessionOwners(peer.id);
  const pid = owners[0]?.pid ?? session.pid;
  const started = owners[0]?.procStart ?? session.procStart;
  if (!isStillSameProcess(pid, started)) return false;
  const args = commandLine(pid);
  return !!args && isCodexExecCommand(args);
}
function isPeerAlive(peer, now = Date.now()) {
  if (!peer) return false;
  if (hostedSupervisorAlive(peer)) return true;
  if (peer.agent === "moss") return false;
  if (isThreadKeyed(peer)) {
    const loaded = codexThreadLoaded(peer.codexHome ?? defaultCodexHome(), peer.sessionId);
    if (loaded === true) return true;
    if (loaded === false) return codexTuiNamesThread(peer.sessionId) || codexExecAlive(peer);
  }
  if (isSessionKeyed(peer)) {
    const owner = sessionOwners(peer.id)[0];
    const pid = owner?.pid ?? peer.pid;
    if (pid <= 1) return false;
    const started = owner?.procStart ?? readSession(peer.id)?.procStart;
    if (!isStillSameProcess(pid, started)) return false;
    if (peer.agent === "workbuddy" && peer.hasListener) return true;
    if (peer.agent === "opencode" || peer.agent === "kilo" || peer.agent === "workbuddy") return now - lastActivity(peer.id) < SERVICE_SESSION_ACTIVE_MS;
    return true;
  }
  if (peer.pid <= 1) return false;
  return isStillSameProcess(peer.pid, peer.procStart);
}
var untitledMoss = (key) => `session-${nameSuffix("moss", key)}`;
function readPeer(id) {
  const m = PEER_DIR_RE.exec(id);
  if (!m) return void 0;
  const agent = m[1];
  const dir = peerDir(id);
  const session = readJson(path5.join(dir, "session.json"));
  const presence = readJson(path5.join(dir, "presence.json"));
  const listener = readJson(path5.join(dir, "listener.json"));
  if (!session && !presence) return void 0;
  const pid = session?.pid ?? presence?.pid ?? Number(m[2]);
  const cwd = session?.cwd || presence?.cwd;
  const codexHome = session?.codexHome || presence?.codexHome || defaultCodexHome();
  const generated = displayName(agent, pid, m[2], cwd);
  const identity = readJson(path5.join(dir, "identity.json"));
  const stable = identity?.name && slugify(identity.name) === identity.name ? identity.name : void 0;
  const name = stable || rememberedName(agent, session?.sessionId) || generated;
  const sessionKeyed = !!session?.sessionId && m[2] === sessionToken(session.sessionId);
  const aliases = [
    cwd ? slugify(path5.basename(cwd)) : "",
    agent === "codex" ? slugify(codexThreadName(codexHome, session?.sessionId) ?? "") : "",
    agent === "moss" ? slugify(mossRecord(id)?.title ?? "") : "",
    agent === "moss" ? untitledMoss(m[2]) : "",
    stable ? slugify(generated) : ""
  ];
  return {
    id,
    agent,
    pid,
    // A session keyed by its id may outlive the process that hosted it when it registered (a Codex thread), or share
    // it with many others (an OpenCode service), so that process's start says nothing about the session.
    procStart: sessionKeyed ? void 0 : session?.procStart || presence?.procStart,
    startedAt: sessionKeyed ? session?.startedAt : void 0,
    sessionId: session?.sessionId,
    cwd,
    codexHome,
    name,
    address: `${agent}:${slugify(name) || id}`,
    stableName: stable,
    duplicate: sessionOwners(id).length > 1,
    hasListener: !!listener && isStillSameProcess(listener.pid, listener.procStart),
    hasServer: !!presence && isStillSameProcess(presence.serverPid, void 0),
    version: presence?.version,
    hookRan: session?.source === "hook",
    toolHookRan: fs5.existsSync(path5.join(dir, "tool-hook.json")),
    aliases: [...new Set(aliases)].filter((a) => a && a !== slugify(name))
  };
}
function launchedTuis() {
  const tuis = [];
  for (const proc of codexTuiProcesses()) {
    if (!isStillSameProcess(proc.pid, proc.start)) continue;
    const launch = codexTuiLaunch(proc.args);
    if (!launch) continue;
    tuis.push({ pid: proc.pid, cwd: proc.cwd || processCwd(proc.pid), threadId: launch.threadId });
  }
  return tuis;
}
function codexTuiNamesThread(threadId) {
  return launchedTuis().some((tui) => tui.threadId === threadId);
}
function carryLaunchedCodexName(sessionId) {
  const chosen = launchedTuis().find((tui) => tui.threadId === sessionId);
  if (!chosen) return void 0;
  const threadPeer = sessionPeerId("codex", chosen.pid, sessionId);
  const pidKey = peerId("codex", chosen.pid);
  if (pidKey !== threadPeer) {
    writeJsonAtomic(linkFile("codex", chosen.pid), { id: threadPeer });
    moveInbox(pidKey, threadPeer);
  }
  const placeholder = readPeer(pidKey);
  return placeholder && !placeholder.sessionId ? placeholder.name : void 0;
}
var peerRef = (peer) => `${peer.address} [${peer.id}]`;

// src/core/tags.ts
var PEER_MESSAGE_TAG = "telepathy-peer-message";
function tagAttr(value) {
  return value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
var escapeTelepathyTags = (text) => text.replace(/<(\/?telepathy-)/gi, "<\\$1");

// src/core/messages.ts
var MSG_FILE_RE = /^m-[0-9a-z]+-[0-9a-f]+\.json$/;
function deliveryBlocked(peerId2, msg, now = Date.now()) {
  if (fs6.existsSync(path6.join(withdrawnDir(peerId2), `${msg.id}.json`))) return true;
  return typeof msg.deliverBy === "number" && Number.isFinite(msg.deliverBy) && now >= msg.deliverBy;
}
function withdrawEverywhere(peerId2, messageId) {
  const file = `${messageId}.json`;
  const dest = path6.join(ensureDir(withdrawnDir(peerId2)), file);
  const sources = [path6.join(inboxDir(peerId2), file), path6.join(archiveDir(peerId2), file)];
  if (!fs6.existsSync(dest)) {
    for (const src of sources) {
      try {
        fs6.renameSync(src, dest);
        break;
      } catch {
      }
    }
  }
  for (const src of sources) {
    try {
      if (fs6.existsSync(src)) fs6.rmSync(src, { force: true });
    } catch {
    }
  }
  if (fs6.existsSync(dest)) return "withdrawn";
  if (sources.some((src) => fs6.existsSync(src))) return "claimed";
  return "missing";
}
function refuseMessage(peerId2, messageId, why) {
  if (withdrawEverywhere(peerId2, messageId) !== "withdrawn") return;
  const file = path6.join(withdrawnDir(peerId2), `${messageId}.json`);
  writeJsonAtomic(file, { ...readJson(file), refused: why });
}
function pendingMessages(peerId2) {
  let files;
  try {
    files = fs6.readdirSync(inboxDir(peerId2)).filter((f) => MSG_FILE_RE.test(f)).sort();
  } catch {
    return [];
  }
  const pending = [];
  for (const file of files) {
    const msg = readJson(path6.join(inboxDir(peerId2), file));
    if (!msg) continue;
    if (deliveryBlocked(peerId2, msg)) {
      withdrawEverywhere(peerId2, msg.id);
      continue;
    }
    pending.push(msg);
  }
  return pending;
}
function archiveSettled(peerId2, id) {
  const dest = path6.join(ensureDir(archiveDir(peerId2)), `${id}.json`);
  for (const dir of [inboxDir(peerId2), withdrawnDir(peerId2)]) {
    try {
      fs6.renameSync(path6.join(dir, `${id}.json`), dest);
      return;
    } catch {
    }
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
  const parent = readJson(path6.join(peerDir(id), "hosted.json"))?.parent;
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

// src/core/status.ts
import path7 from "node:path";

// src/core/codex-activity.ts
var TAIL_STEPS = [1024 * 1024, 16 * 1024 * 1024];

// src/core/status.ts
var statusFile = (id) => path7.join(peerDir(id), "status.json");
function writeStatus(id, status, now = Date.now()) {
  writeJsonAtomic(statusFile(id), { status, at: new Date(now).toISOString() });
}
var STALE_MS = 15 * 6e4;

// src/headless/peer.ts
import fs7 from "node:fs";
import path8 from "node:path";
function writeHosted(peerId2, parent) {
  writeJsonAtomic(path8.join(peerDir(peerId2), "hosted.json"), {
    pid: process.pid,
    procStart: procStart(process.pid),
    ...parent ? { parent } : {}
  });
}
function clearHosted(peerId2) {
  try {
    fs7.rmSync(path8.join(peerDir(peerId2), "hosted.json"), { force: true });
  } catch {
  }
}
function appendTranscript(peerId2, text) {
  const file = path8.join(ensureDir(peerDir(peerId2)), "delivery-transcript.jsonl");
  fs7.appendFileSync(file, JSON.stringify({ at: (/* @__PURE__ */ new Date()).toISOString(), text }) + "\n");
}

// src/moss/turn.ts
var MOSS_PLUGIN_ID = "telepathy";
var TURN_MAX = 15500;
var oneLine = (text, max) => text.replace(/[\p{C}\s]+/gu, " ").trim().slice(0, max);
var senderLine = (msg) => oneLine(`${agentLabel(msg.from.agent)} session ${msg.from.address}`, 120);
var replyTo = (msg) => `use SendMessage with to: "${MOSS_PLUGIN_ID}:${escapeTelepathyTags(msg.from.address)}"`;
function mossTurn(msg) {
  const reply = `To reply, ${replyTo(msg)}.`;
  const whole = formatAsUserTurn(msg, reply);
  if (whole.length <= TURN_MAX) return whole;
  const more = `

[The message goes on: ${msg.body.length} characters in all. Read it in full with telepathy's read_messages tool, id "${msg.id}".]`;
  let keep = msg.body.length;
  for (; ; ) {
    keep = Math.max(0, keep - Math.max(200, formatAsUserTurn({ ...msg, body: msg.body.slice(0, keep) + more }, reply).length - TURN_MAX));
    const cut = formatAsUserTurn({ ...msg, body: msg.body.slice(0, keep) + more }, reply);
    if (cut.length <= TURN_MAX || keep === 0) return cut;
  }
}

// src/moss/host.ts
var SESSION_ACTIVE_MS = 12 * 60 * 6e4;
var USED_STEP_MS = 10 * 6e4;
var PUMP_MS = 500;
var SYNC_MS = 5e3;
var LIST_MS = 3500;
var SEND_MS = 11e4;
var RETRY_MS = 2e3;
var REFUSED = /* @__PURE__ */ new Set(["refused", "not_found", "invalid", "computer_offline", "bot_asleep"]);
var mossPeerId = (session) => sessionPeerId("moss", process.pid, session);
var failure = (err) => err instanceof Error ? err.message : String(err);
var codeOf = (err) => String(err?.code);
var refusal = (err) => codeOf(err) === "bot_asleep" ? "its bot is paused or asleep: MOSS can't reach a device that runs it" : failure(err).replace(/\s+/g, " ").trim().replace(/\.$/, "").slice(0, 300);
function residentOf(s) {
  const slug = slugify(s.name ?? "");
  const bot = s.kind === "bot";
  const key = sessionToken(s.id) ?? s.id;
  return {
    session: s.id,
    peer: mossPeerId(s.id),
    kind: s.kind,
    bot: s.bot,
    name: bot ? slug || slugify(s.id) : slug ? `${slug}-${nameSuffix("moss", key)}` : untitledMoss(key),
    title: bot ? void 0 : s.name,
    status: s.state === "working" ? "busy" : "idle"
  };
}
var MossHost = class {
  #api;
  #residents = /* @__PURE__ */ new Map();
  #known = /* @__PURE__ */ new Map();
  /** When a session was last in use, as far as telepathy saw. */
  #used = /* @__PURE__ */ new Map();
  /** Sessions that wrote through telepathy: a routine's run is listed only then. */
  #spoke = /* @__PURE__ */ new Set();
  #offs = [];
  #pump;
  #timers = /* @__PURE__ */ new Set();
  #delivering = /* @__PURE__ */ new Set();
  #done = /* @__PURE__ */ new Set();
  #retryAt = /* @__PURE__ */ new Map();
  #syncing;
  #again = false;
  #contacts;
  #stopped = false;
  constructor(api) {
    this.#api = api;
  }
  async start() {
    await this.#hello();
    if (this.#stopped) return;
    try {
      const off = this.#api.sessions.watchNames(({ event, session }) => {
        if (event === "began") this.#used.set(session.id, Date.now());
        void this.sync();
      });
      this.#offs.push(off);
    } catch (err) {
      debugLog("moss", `the watch did not open: ${failure(err)}`);
    }
    await this.sync();
    if (this.#stopped) return;
    const regular = setInterval(() => void this.sync(), SYNC_MS);
    this.#offs.push(() => clearInterval(regular));
    this.#pump = setInterval(() => this.#tick(), PUMP_MS);
  }
  stop() {
    this.#stopped = true;
    clearInterval(this.#pump);
    for (const off of this.#offs.splice(0)) off();
    for (const timer of this.#timers) clearTimeout(timer);
    for (const r of this.#residents.values()) this.#leave(r.peer);
    this.#residents.clear();
    fs8.rmSync(mossEngineFile(), { force: true });
  }
  #later(ms, run) {
    const timer = setTimeout(() => {
      this.#timers.delete(timer);
      if (!this.#stopped) run();
    }, ms);
    this.#timers.add(timer);
  }
  /**
   * The sandbox has no `ps`, so the program outside says when this process started: a reused pid is then no peer. It
   * names MOSS's engine too, by which an agent MOSS runs knows that it has its name already (core/moss.ts).
   */
  async #hello() {
    try {
      const answer = await this.#run(["hello", "--pid", String(process.pid)], { timeoutMs: 1e4 });
      if (typeof answer.start === "string") noteOwnStart(answer.start);
      if (typeof answer.engine?.pid === "number") writeJsonAtomic(mossEngineFile(), answer.engine);
    } catch (err) {
      debugLog("moss", failure(err));
    }
  }
  /** `telepathy moss <args>` outside MOSS's sandbox, which answers one JSON object. Throws a line a person can act on. */
  async #run(args, opts) {
    let ran;
    try {
      ran = await this.#api.outside.run("telepathy", ["moss", ...args], opts);
    } catch (err) {
      const why = failure(err);
      throw new Error(/isn't on your PATH/.test(why) ? "the telepathy command is not installed on this device: npm install -g telepathy-cli" : why);
    }
    if (ran.timedOut) throw new Error("the telepathy command did not answer in time");
    const line = ran.stdout.trim().split("\n").pop() ?? "";
    try {
      const answer = JSON.parse(line);
      if (typeof answer === "object" && answer !== null) return answer;
    } catch {
    }
    if (/Unknown command "moss"/.test(ran.stderr)) throw new Error("the telepathy command on this device is too old for MOSS: npm install -g telepathy-cli@latest");
    throw new Error(`the telepathy command failed${ran.stderr.trim() ? `: ${ran.stderr.trim().split("\n").pop()?.slice(0, 200)}` : ""}`);
  }
  /** Brings the peers in line with the bots and sessions that live here now. A call during one runs it once more. */
  sync() {
    if (this.#syncing) {
      this.#again = true;
      return this.#syncing;
    }
    this.#syncing = (async () => {
      do {
        this.#again = false;
        await this.#syncOnce();
      } while (this.#again && !this.#stopped);
    })().finally(() => this.#syncing = void 0);
    return this.#syncing;
  }
  async #syncOnce() {
    let names;
    try {
      names = await this.#api.sessions.names();
    } catch (err) {
      debugLog("moss", `could not list: ${failure(err)}`);
      this.#later(RETRY_MS, () => void this.sync());
      return;
    }
    if (this.#stopped) return;
    const next = /* @__PURE__ */ new Map();
    for (const s of names) if (s.state !== "ended" && this.#inUse(s)) next.set(s.id, residentOf(s));
    for (const [session, r] of this.#residents) if (!next.has(session)) this.#leave(r.peer);
    for (const r of next.values()) this.#join(r);
    this.#residents = next;
  }
  /** By when MOSS says it was last used, where it does, or telepathy saw it used itself, also before MOSS's last start. */
  #inUse(s) {
    if (s.state === "working") this.#used.set(s.id, Date.now());
    if (s.kind === "bot") return true;
    if (s.kind === "side-thread") return this.#spoke.has(s.id);
    const used = Math.max(s.usedAt ?? 0, this.#used.get(s.id) ?? (Date.parse(mossRecord(mossPeerId(s.id))?.usedAt ?? "") || 0));
    return Date.now() - used < SESSION_ACTIVE_MS;
  }
  #join(r) {
    const old = mossRecord(r.peer);
    const used = this.#used.get(r.session);
    const keepUse = used !== void 0 && used - (Date.parse(old?.usedAt ?? "") || 0) > USED_STEP_MS;
    const as = JSON.stringify([r.name, r.title, r.status]);
    if (!keepUse && old && this.#known.get(r.peer) === as && fs8.existsSync(path9.join(peerDir(r.peer), "hosted.json"))) return;
    try {
      if (r.kind !== "bot" && keepSessionName("moss", r.session, r.name) === untitledMoss(sessionToken(r.session) ?? r.session)) renameSession("moss", r.session, r.name);
      registerSession("moss", process.pid, { sessionId: r.session, source: "plugin" }, r.peer);
      focusSessionOwner(r.peer, process.pid);
      if (r.kind === "bot") registerStableName("moss", r.peer, r.name);
      this.#record(r.peer, { title: r.title, ...used === void 0 ? {} : { usedAt: new Date(used).toISOString() } });
      writeStatus(r.peer, r.status);
      registerListener("moss", process.pid, r.peer);
      writeHosted(r.peer);
      this.#known.set(r.peer, as);
    } catch (err) {
      debugLog("moss", `could not register ${r.peer}: ${failure(err)}`);
      this.#known.delete(r.peer);
    }
  }
  #record(peer, change) {
    writeJsonAtomic(mossRecordFile(peer), { ...mossRecord(peer), ...change });
  }
  /** The session ended, was unused for long or no longer has the plugin, or MOSS stops: a sender hears that it is offline. */
  #leave(peer) {
    this.#known.delete(peer);
    clearHosted(peer);
    clearListener(peer);
    try {
      notePeerExit(peer);
    } catch {
    }
  }
  #tick() {
    for (const r of this.#residents.values()) {
      if (this.#delivering.has(r.peer)) continue;
      const waiting = pendingMessages(r.peer).filter((m) => !this.#done.has(m.id) && (this.#retryAt.get(m.id) ?? 0) <= Date.now());
      if (!waiting.length) continue;
      this.#delivering.add(r.peer);
      void this.#handIn(r, waiting).finally(() => this.#delivering.delete(r.peer));
    }
  }
  async #handIn(r, messages) {
    for (const msg of messages) {
      if (this.#stopped) return;
      try {
        const now = (await this.#api.sessions.names()).find((s) => s.id === r.session);
        if (!now || now.state === "ended") return await this.sync();
        if (!pendingMessages(r.peer).some((m) => m.id === msg.id)) continue;
        await this.#api.conversation.send(r.session, mossTurn(msg), { sender: senderLine(msg), id: msg.id });
      } catch (err) {
        debugLog("moss", `${msg.id} to ${r.peer} was not taken: ${codeOf(err)} ${failure(err)}`);
        if (REFUSED.has(codeOf(err))) {
          refuseMessage(r.peer, msg.id, refusal(err));
          continue;
        }
        this.#retryAt.set(msg.id, Date.now() + RETRY_MS);
        return;
      }
      this.#done.add(msg.id);
      this.#retryAt.delete(msg.id);
      this.#used.set(r.session, Date.now());
      appendTranscript(r.peer, `${messageMarker(msg.id)} handed to MOSS`);
      archiveSettled(r.peer, msg.id);
    }
  }
  /**
   * The peer a session speaks as: its own, or its bot's for a routine's run, whose answers belong in the bot's
   * conversation. A MOSS that names a bot's conversation without the bot's id leaves that to be learned when the bot
   * itself is heard; until then the run speaks for itself.
   */
  async #speaker(asker) {
    if (asker.kind === "side-thread" && asker.bot !== void 0) {
      const bot = [...this.#residents.values()].find((r2) => r2.kind === "bot" && (r2.bot ?? mossRecord(r2.peer)?.bot) === asker.bot);
      if (bot) return bot.peer;
    }
    this.#used.set(asker.id, Date.now());
    this.#spoke.add(asker.id);
    if (!this.#residents.has(asker.id)) await this.sync();
    const r = this.#residents.get(asker.id);
    if (r?.kind === "bot" && asker.bot !== void 0 && mossRecord(r.peer)?.bot !== asker.bot) this.#record(r.peer, { bot: asker.bot });
    return r?.peer;
  }
  async list() {
    const fresh = this.#run(["peers"], { timeoutMs: 2e4 }).then((answer) => this.#contacts = Array.isArray(answer.contacts) ? answer.contacts : []);
    fresh.catch(() => void 0);
    let timer;
    const late = new Promise((_, reject) => timer = setTimeout(() => reject(new Error("telepathy is slow to list its sessions")), LIST_MS));
    try {
      return await Promise.race([fresh, late]);
    } catch (err) {
      if (this.#contacts) return this.#contacts;
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
  async send(args) {
    const until = Date.now() + SEND_MS;
    try {
      const as = await this.#speaker(args.session);
      if (!as) return { refused: "telepathy doesn't know this session yet; try again in a moment" };
      const answer = await this.#run(["send", "--as", as, "--to", args.address, "--until", String(until)], { input: args.text, timeoutMs: SEND_MS + 5e3 });
      return typeof answer.status === "string" ? { said: answer.status } : { refused: typeof answer.error === "string" ? answer.error : "telepathy gave no reason" };
    } catch (err) {
      return { refused: failure(err) };
    }
  }
};
var host;
async function start(api) {
  host?.stop();
  host = new MossHost(api);
  await host.start();
}
function stop() {
  host?.stop();
  host = void 0;
}
var contacts = {
  list: async () => host ? await host.list() : [],
  send: async (args) => host ? await host.send(args) : { refused: "telepathy is still starting" }
};
export {
  MossHost,
  contacts,
  mossPeerId,
  start,
  stop
};
