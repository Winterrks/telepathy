import { createRequire as __umCreateRequire } from 'node:module'; const require = __umCreateRequire(import.meta.url);

// src/update-all.ts
import { spawn as spawn5 } from "node:child_process";
import fs16 from "node:fs";
import os9 from "node:os";
import path19 from "node:path";

// src/cli-self-update.ts
import { execFileSync as execFileSync5, spawn } from "node:child_process";
import fs10 from "node:fs";
import path12 from "node:path";

// src/cli/harnesses.ts
import { execFileSync } from "node:child_process";
import fs3 from "node:fs";
import path4 from "node:path";

// src/core/agents.ts
import path from "node:path";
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
var INTERPRETERS = /^(node|nodejs|bun|deno|python(\d+(\.\d+)*)?|Python)$/;
function isAgentProcess(agent, comm, args, kernelName = () => void 0) {
  const spec = SPECS[agent];
  const exe = path.basename(comm);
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

// src/core/workbuddy-cli.ts
import fs2 from "node:fs";
import os2 from "node:os";
import path3 from "node:path";

// src/core/sandbox-launch.ts
import fs from "node:fs";
import os from "node:os";
import path2 from "node:path";
function inTestSandbox() {
  return process.env.TELEPATHY_SANDBOX === "1";
}
function realpathOr(file) {
  try {
    return fs.realpathSync(file);
  } catch {
    return path2.resolve(file);
  }
}
function resolveOnPath(cmd, env = process.env) {
  if (cmd.includes("/") || cmd.includes("\\")) {
    const abs = path2.resolve(cmd);
    return fs.existsSync(abs) ? abs : void 0;
  }
  for (const dir of (env.PATH ?? "").split(path2.delimiter)) {
    if (!dir) continue;
    const candidate = path2.join(dir, cmd);
    if (fs.existsSync(candidate)) return candidate;
  }
  return void 0;
}
function sandboxAllowsExecutable(file) {
  if (!inTestSandbox()) return true;
  const resolved = realpathOr(file);
  const configured = process.env.TELEPATHY_CODEX_BIN;
  if (configured && realpathOr(configured) === resolved) return true;
  const tmp = realpathOr(os.tmpdir());
  return resolved === tmp || resolved.startsWith(tmp + path2.sep);
}
function sandboxSpawnBlock(cmd, env = process.env) {
  if (!inTestSandbox()) return void 0;
  const resolved = resolveOnPath(cmd, env);
  if (!resolved || sandboxAllowsExecutable(resolved)) return void 0;
  return `refusing to run ${resolved} from a test sandbox`;
}

// src/core/workbuddy-cli.ts
var APPS = [
  { name: "WorkBuddy AI.app", dir: ".workbuddy-ai" },
  { name: "WorkBuddy.app", dir: ".workbuddy" }
];
var appRoots = () => inTestSandbox() ? [process.env.TELEPATHY_WORKBUDDY_APPS ?? ""].filter(Boolean) : ["/Applications", path3.join(os2.homedir(), "Applications")];
function workbuddyApps(roots = appRoots()) {
  return APPS.flatMap(({ name, dir }) => {
    const cli = roots.map((root) => path3.join(root, name, "Contents", "Resources", "app.asar.unpacked", "cli", "bin", "codebuddy")).find((file) => fs2.existsSync(file));
    return cli ? [{ cli, configDir: path3.join(os2.homedir(), dir) }] : [];
  });
}
var workbuddyStep = (app, args) => ({
  cmd: app.cli,
  args,
  env: { CODEBUDDY_FORCE_LITE_WB_BUNDLE: "1", CODEBUDDY_CONFIG_DIR: app.configDir }
});
var workbuddyAppOf = (pluginDir, apps = workbuddyApps()) => apps.find((app) => path3.resolve(pluginDir).startsWith(app.configDir + path3.sep));
var buddyFailed = (output) => /✘|Authentication required|is not installed|not found|^\s*(Error|Failed)\b/m.test(output);

// src/cli/harnesses.ts
var REPO = "https://github.com/Winterrks/telepathy";
var OPENCODE_SPEC = `telepathy@git+${REPO}.git`;
var HARNESSES = [
  {
    agent: "claude",
    bins: ["claude"],
    passthroughBin: "claude",
    defaultMode: "acp",
    headless: "claude",
    acp: {
      bin: "claude-agent-acp",
      fallbacks: ["claude-code-acp"],
      args: [],
      adapter: true,
      installHint: "npm install -g @agentclientprotocol/claude-agent-acp",
      replaces: "@zed-industries/claude-agent-acp"
    },
    install: {
      kind: "commands",
      steps: [
        { cmd: "claude", args: ["plugin", "marketplace", "add", "Winterrks/telepathy"] },
        { cmd: "claude", args: ["plugin", "install", "telepathy@telepathy"] }
      ]
    }
  },
  {
    agent: "codex",
    bins: ["codex"],
    passthroughBin: "codex",
    defaultMode: "acp",
    headless: "codex",
    // The ACP project's adapter runs Codex's own app-server. Zed's earlier one bundled a copy of Codex that fell
    // behind the CLI and refused config.toml settings the CLI reads.
    acp: { bin: "codex-acp", args: [], adapter: true, installHint: "npm install -g @agentclientprotocol/codex-acp", replaces: "@zed-industries/codex-acp" },
    install: {
      kind: "commands",
      steps: [
        { cmd: "codex", args: ["plugin", "marketplace", "add", "Winterrks/telepathy"] },
        { cmd: "codex", args: ["plugin", "add", "telepathy@telepathy"] }
      ]
    }
  },
  {
    agent: "opencode",
    bins: ["opencode"],
    passthroughBin: "opencode",
    defaultMode: "acp",
    headless: "opencode",
    acp: { bin: "opencode", args: ["acp"], adapter: false },
    install: { kind: "commands", steps: [{ cmd: "opencode", args: ["plugin", "add", OPENCODE_SPEC] }] }
  },
  {
    agent: "kilo",
    bins: ["kilo", "kilocode"],
    passthroughBin: "kilo",
    defaultMode: "acp",
    headless: "opencode",
    acp: { bin: "kilo", fallbacks: ["kilocode"], args: ["acp"], adapter: false },
    install: { kind: "kilo-config" }
  },
  {
    agent: "copilot",
    bins: ["copilot"],
    passthroughBin: "copilot",
    defaultMode: "acp",
    headless: "acp",
    acp: { bin: "copilot", args: ["--acp"], adapter: false },
    install: {
      kind: "commands",
      steps: [
        { cmd: "copilot", args: ["plugin", "marketplace", "add", "Winterrks/telepathy"] },
        { cmd: "copilot", args: ["plugin", "install", "telepathy@telepathy"] }
      ]
    }
  },
  {
    agent: "qwen",
    bins: ["qwen"],
    passthroughBin: "qwen",
    defaultMode: "acp",
    headless: "acp",
    deliveryNote: "Qwen Code cannot wake an idle session; a message arrives on the next turn.",
    acp: { bin: "qwen", args: ["--acp"], adapter: false },
    install: {
      kind: "commands",
      steps: [{ cmd: "qwen", args: ["extensions", "install", `${REPO}/archive/refs/heads/main.tar.gz`, "--auto-update"] }]
    }
  },
  {
    agent: "grok",
    bins: ["grok"],
    passthroughBin: "grok",
    defaultMode: "acp",
    acp: { bin: "grok", args: ["agent", "stdio"], adapter: false },
    deliveryNote: "Grok wakes an idle session only after it starts the telepathy monitor, on its first prompt.",
    install: {
      kind: "commands",
      steps: [{ cmd: "grok", args: ["plugin", "install", "Winterrks/telepathy#plugin", "--trust"] }]
    }
  },
  {
    agent: "devin",
    bins: ["devin"],
    passthroughBin: "devin",
    defaultMode: "acp",
    acp: { bin: "devin", args: ["acp"], adapter: false },
    deliveryNote: "Devin cannot wake an idle session; a message arrives on the next turn.",
    install: { kind: "commands", steps: [{ cmd: "devin", args: ["plugins", "install", "Winterrks/telepathy#plugin"] }] }
  },
  {
    agent: "antigravity",
    bins: ["agy", "antigravity"],
    passthroughBin: "agy",
    defaultMode: "acp",
    headless: "antigravity",
    deliveryNote: "Antigravity CLI delivers at the next turn (no idle inject). The App is woken by the telepathy sidecar. The IDE has no idle wake yet.",
    acp: { bin: "agy", fallbacks: ["antigravity", "antigravity-acp", "agy_acp_server.par"], args: ["acp"], adapter: false },
    install: {
      kind: "commands",
      steps: [{ cmd: "agy", args: ["plugin", "install", `${REPO}/tree/main/antigravity`] }],
      note: "Enables the App sidecar in ~/.gemini/config/config.json. A leftover ~/.gemini/extensions/telepathy is removed so `agy plugin import gemini` does not install telepathy twice."
    }
  },
  {
    agent: "cursor",
    bins: ["cursor-agent"],
    passthroughBin: "cursor-agent",
    defaultMode: "acp",
    acp: { bin: "cursor-agent", args: ["acp"], adapter: false },
    deliveryNote: "Cursor hands a message over after the next tool call; it does not wake an idle session.",
    install: {
      kind: "commands",
      steps: [{ cmd: "cursor-agent", args: ["plugin", "marketplace", "add", REPO] }],
      note: "Then install telepathy from the Marketplace tab of /plugin in the Cursor CLI."
    }
  },
  {
    agent: "kimi",
    bins: ["kimi", "kimi-code"],
    passthroughBin: "kimi",
    defaultMode: "acp",
    acp: { bin: "kimi", fallbacks: ["kimi-code"], args: ["acp"], adapter: false },
    deliveryNote: "Kimi Code cannot wake an idle session; a message arrives on the next turn.",
    install: { kind: "kimi" }
  },
  {
    agent: "codebuddy",
    bins: ["codebuddy", "cbc"],
    passthroughBin: "codebuddy",
    defaultMode: "acp",
    acp: { bin: "codebuddy", fallbacks: ["cbc"], args: ["--acp"], adapter: false },
    install: {
      kind: "commands",
      steps: [
        { cmd: "codebuddy", args: ["plugin", "marketplace", "add", "Winterrks/telepathy"] },
        { cmd: "codebuddy", args: ["plugin", "install", "telepathy@telepathy"], failed: buddyFailed }
      ]
    }
  },
  {
    // A desktop app: it has no command to run and no ACP mode. Setup and update still cover it.
    agent: "workbuddy",
    bins: ["workbuddy"],
    defaultMode: "passthrough",
    deliveryNote: "WorkBuddy is a desktop app: open it, and its tasks are reachable through the plugin.",
    install: { kind: "workbuddy" }
  },
  {
    agent: "hermes",
    bins: ["hermes"],
    passthroughBin: "hermes",
    defaultMode: "passthrough",
    deliveryNote: "Telepathy has no Hermes plugin yet. The process starts, and it will not see messages.",
    install: { kind: "none", instructions: "Telepathy has no Hermes install command yet." }
  },
  {
    agent: "openclaw",
    bins: ["openclaw"],
    passthroughBin: "openclaw",
    defaultMode: "passthrough",
    deliveryNote: "Telepathy has no OpenClaw plugin yet. The process starts, and it will not see messages.",
    install: { kind: "none", instructions: "Telepathy has no OpenClaw install command yet." }
  },
  {
    agent: "pi",
    bins: ["pi"],
    passthroughBin: "pi",
    defaultMode: "passthrough",
    deliveryNote: "Telepathy has no Pi plugin yet. The process starts, and it will not see messages.",
    install: { kind: "none", instructions: "Telepathy has no Pi install command yet." }
  }
];
var harnesses = () => HARNESSES;
function binPath(cmd, env = process.env) {
  try {
    const found = execFileSync(process.platform === "win32" ? "where" : "which", [cmd], { env, encoding: "utf8" }).split("\n")[0].trim();
    return found ? fs3.realpathSync(found) : void 0;
  } catch {
    return void 0;
  }
}
function retiredAdapter(acp, env = process.env) {
  if (!acp.replaces) return void 0;
  const found = binPath(acp.bin, env);
  return found && found.split(path4.sep).join("/").includes(`/node_modules/${acp.replaces}/`) ? acp.replaces : void 0;
}

// src/cli/launch.ts
import path10 from "node:path";

// src/core/installs.ts
import fs5 from "node:fs";
import os4 from "node:os";
import path6 from "node:path";

// src/core/paths.ts
import fs4 from "node:fs";
import os3 from "node:os";
import path5 from "node:path";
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
  return configuredEnv("TELEPATHY_HOME") || path5.join(os3.homedir(), ".telepathy");
}
var peersDir = () => path5.join(stateDir(), "peers");
var peerDir = (id) => path5.join(peersDir(), id);
var inboxDir = (id) => path5.join(peerDir(id), "inbox");
function ensureDir(dir) {
  fs4.mkdirSync(dir, { recursive: true, mode: 448 });
  return dir;
}
function writeJsonAtomic(file, value) {
  ensureDir(path5.dirname(file));
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    fs4.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 384 });
    fs4.renameSync(tmp, file);
  } catch (err) {
    fs4.rmSync(tmp, { force: true });
    throw err;
  }
}
function readJson(file) {
  try {
    return JSON.parse(fs4.readFileSync(file, "utf8"));
  } catch {
    return void 0;
  }
}

// src/core/installs.ts
var home = () => os4.homedir();
var cacheHome = () => process.env.XDG_CACHE_HOME || path6.join(home(), ".cache");
var dataHome = () => process.env.XDG_DATA_HOME || path6.join(home(), ".local", "share");
function resolveReal(dir) {
  const abs = path6.resolve(dir);
  const missing = [];
  let current = abs;
  while (current !== path6.dirname(current)) {
    try {
      return path6.join(fs5.realpathSync(current), ...missing);
    } catch {
      missing.unshift(path6.basename(current));
      current = path6.dirname(current);
    }
  }
  return abs;
}
function genericDir(dir) {
  const normalized = resolveReal(dir);
  if (normalized === path6.parse(normalized).root) return true;
  const generic = ["/tmp", "/var", "/private", "/private/tmp", "/var/tmp", "/private/var"];
  if (generic.includes(normalized)) return true;
  try {
    const tmp = resolveReal(os4.tmpdir());
    if (normalized === tmp || normalized === path6.dirname(tmp)) return true;
  } catch {
  }
  return false;
}
function isolatedStateRoots() {
  const explicit = configuredEnv("TELEPATHY_HOME");
  if (!explicit) return void 0;
  const state = resolveReal(explicit);
  let passwd = path6.resolve(os4.userInfo().homedir);
  try {
    passwd = fs5.realpathSync(passwd);
  } catch {
  }
  if (state === resolveReal(path6.join(passwd, ".telepathy"))) return void 0;
  const parent = path6.dirname(state);
  const roots = [genericDir(parent) || parent === passwd ? state : parent];
  let apparent = path6.resolve(os4.homedir());
  try {
    apparent = fs5.realpathSync(apparent);
  } catch {
  }
  const covered = roots.some((root) => apparent === root || apparent.startsWith(root + path6.sep));
  if (apparent !== passwd && !covered) roots.push(apparent);
  return roots;
}
function inRoots(dir, roots) {
  const resolved = resolveReal(dir);
  return roots.some((root) => resolved === root || resolved.startsWith(root + path6.sep));
}
function outsideIsolatedHome(dir) {
  const roots = isolatedStateRoots();
  if (!roots) return false;
  return !inRoots(dir, roots);
}
function readVersion(file) {
  try {
    const version2 = JSON.parse(fs5.readFileSync(file, "utf8")).version;
    return typeof version2 === "string" ? version2 : void 0;
  } catch {
    return void 0;
  }
}
function builtVersion(dir) {
  try {
    return /^\s*(?:var )?VERSION = (?:true \? )?"(\d+\.\d+\.\d+[^"]*)"/m.exec(fs5.readFileSync(path6.join(dir, "dist", "server.mjs"), "utf8"))?.[1];
  } catch {
    return void 0;
  }
}
var list = (dir) => {
  try {
    return fs5.readdirSync(dir);
  } catch {
    return [];
  }
};
var versionParts = (v) => v.split(/[.-]/).map((n) => Number.parseInt(n, 10) || 0);
function isNewer(a, b) {
  const [x, y] = [versionParts(a), versionParts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return false;
}
function newestOf(installs) {
  return installs.reduce((best, i) => !best || isNewer(i.version, best.version) ? i : best, void 0);
}
function claude() {
  const configDir = process.env.CLAUDE_CONFIG_DIR || path6.join(home(), ".claude");
  let plugins = {};
  try {
    plugins = JSON.parse(fs5.readFileSync(path6.join(configDir, "plugins", "installed_plugins.json"), "utf8")).plugins ?? {};
  } catch {
    return [];
  }
  return Object.entries(plugins).filter(([key]) => key.startsWith("telepathy@")).flatMap(
    ([key, entries2]) => (entries2 ?? []).filter((e) => e.version && e.installPath).map((e) => ({ agent: "claude", version: e.version, dir: e.installPath, marketplace: key.slice("telepathy@".length) }))
  );
}
var workbuddyDirs = () => [".workbuddy-ai", ".workbuddy"].map((dir) => path6.join(home(), dir));
function buddy(agent) {
  const dirs = agent === "workbuddy" ? workbuddyDirs() : [configuredEnv("CODEBUDDY_CONFIG_DIR") || path6.join(home(), ".codebuddy")];
  return dirs.flatMap((dir) => {
    const record2 = readJson(path6.join(dir, "plugins", "installed_plugins.json"));
    return Object.entries(record2?.plugins ?? {}).filter(([key]) => key.startsWith("telepathy@")).flatMap(
      ([key, entries2]) => (Array.isArray(entries2) ? entries2 : []).filter((e) => e.version && e.installPath).map((e) => ({ agent, version: e.version, dir: e.installPath, marketplace: key.slice("telepathy@".length) }))
    );
  });
}
function codex() {
  const cache3 = path6.join(process.env.CODEX_HOME || path6.join(home(), ".codex"), "plugins", "cache");
  return list(cache3).flatMap((marketplace) => {
    const parent = path6.join(cache3, marketplace, "telepathy");
    const newest = newestOf(list(parent).filter((v) => /^\d+\.\d+\.\d+/.test(v)).map((version2) => ({ agent: "codex", version: version2, dir: path6.join(parent, version2), marketplace })));
    return newest ? [newest] : [];
  });
}
function extension(agent) {
  const dir = path6.join(home(), `.${agent}`, "extensions", "telepathy");
  const version2 = readVersion(path6.join(dir, `${agent}-extension.json`));
  return version2 ? [{ agent, version: version2, dir }] : [];
}
var COPILOT_MANIFESTS = [".github/plugin/plugin.json", ".plugin/plugin.json", "plugin.json", ".claude-plugin/plugin.json"];
function manifestAt(dir) {
  for (const rel of COPILOT_MANIFESTS) {
    const body = readJson(path6.join(dir, rel));
    if (!body) continue;
    const name = typeof body.name === "string" ? body.name : void 0;
    const version2 = typeof body.version === "string" ? body.version : void 0;
    if (!name && !version2) continue;
    return { name, version: version2 };
  }
  return void 0;
}
function asCopilotInstall(dir, marketplace, version2) {
  const manifest = manifestAt(dir);
  if (manifest?.name && manifest.name !== "telepathy") return void 0;
  const found = manifest?.version ?? version2;
  if (!found) return void 0;
  const named = manifest?.name === "telepathy" || path6.basename(dir) === "telepathy" || !manifest && version2 !== void 0;
  if (!named) return void 0;
  return { agent: "copilot", version: found, dir, ...marketplace ? { marketplace } : {} };
}
function copilotTree(root) {
  return list(root).flatMap((marketplace) => {
    const marketName = marketplace === "_direct" ? void 0 : marketplace;
    return list(path6.join(root, marketplace)).flatMap((child) => {
      const install = asCopilotInstall(path6.join(root, marketplace, child), marketName);
      return install ? [install] : [];
    });
  });
}
function stringField(record2, ...keys) {
  for (const key of keys) {
    const value = record2[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return void 0;
}
function installFromRecord(entry) {
  if (!entry || typeof entry !== "object") return void 0;
  const record2 = entry;
  if (record2.name !== "telepathy" || record2.enabled === false) return void 0;
  const source = record2.source;
  let sourcePath;
  if (source && typeof source === "object") {
    const body = source;
    const kind = typeof body.source === "string" ? body.source : "";
    if (typeof body.path === "string" && (!kind || kind === "local" || kind === "directory")) sourcePath = body.path;
  }
  const dir = [stringField(record2, "cache_path", "cachePath"), sourcePath].find((candidate) => candidate && fs5.existsSync(candidate));
  if (!dir) return void 0;
  const marketplace = typeof record2.marketplace === "string" && record2.marketplace && record2.marketplace !== "local" ? record2.marketplace : void 0;
  const version2 = typeof record2.version === "string" ? record2.version : void 0;
  return asCopilotInstall(dir, marketplace, version2);
}
function installsFromConfigFile(file) {
  const body = readJson(file);
  if (!body) return [];
  const lists = [body.installedPlugins, body.installed_plugins].filter(Array.isArray);
  return lists.flatMap((list2) => list2.flatMap((entry) => {
    const install = installFromRecord(entry);
    return install ? [install] : [];
  }));
}
function marketplaceDirs(file, base) {
  const markets = readJson(file)?.extraKnownMarketplaces;
  if (!markets || typeof markets !== "object") return [];
  const dirs = [];
  for (const value of Object.values(markets)) {
    if (!value || typeof value !== "object") continue;
    const source = value.source;
    if (!source || typeof source !== "object") continue;
    const body = source;
    const kind = typeof body.source === "string" ? body.source : "";
    if (typeof body.path !== "string" || !body.path) continue;
    if (kind && kind !== "directory" && kind !== "local") continue;
    dirs.push(path6.resolve(base, body.path));
  }
  return dirs;
}
function pluginsInFolder(dir, marketplace) {
  const own = asCopilotInstall(dir, marketplace);
  const children = list(dir).flatMap((child) => {
    const install = asCopilotInstall(path6.join(dir, child), marketplace);
    return install ? [install] : [];
  });
  return [...own ? [own] : [], ...children];
}
function launchCwd(argv = process.argv) {
  let cwd = process.cwd();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--cwd" && argv[i + 1] && !argv[i + 1].startsWith("--")) cwd = path6.resolve(argv[++i]);
    else if (arg.startsWith("--cwd=")) cwd = path6.resolve(arg.slice("--cwd=".length));
  }
  return cwd;
}
function pluginDirsFromArgv(argv = process.argv) {
  const cwd = launchCwd(argv);
  const dirs = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--plugin-dir" && argv[i + 1] && !argv[i + 1].startsWith("-")) dirs.push(path6.resolve(cwd, argv[++i]));
    else if (arg.startsWith("--plugin-dir=")) dirs.push(path6.resolve(cwd, arg.slice("--plugin-dir=".length)));
  }
  return dirs;
}
function copilotConfigDirs() {
  const dirs = [];
  const add = (dir) => {
    if (!dir) return;
    const resolved = path6.resolve(dir);
    if (!dirs.includes(resolved)) dirs.push(resolved);
  };
  add(configuredEnv("COPILOT_HOME"));
  add(path6.join(home(), ".copilot"));
  add(configuredEnv("TELEPATHY_HOME") ? path6.join(configuredEnv("TELEPATHY_HOME"), ".copilot") : void 0);
  for (const root of isolatedStateRoots() ?? []) add(path6.join(root, ".copilot"));
  return dirs;
}
function dedupeInstalls(installs) {
  const byDir = /* @__PURE__ */ new Map();
  for (const install of installs) {
    let key = install.dir;
    try {
      key = resolveReal(install.dir);
    } catch {
    }
    const prev = byDir.get(key);
    if (!prev || install.marketplace && !prev.marketplace && !isNewer(prev.version, install.version) || isNewer(install.version, prev.version)) {
      byDir.set(key, install);
    }
  }
  return [...byDir.values()];
}
function copilot() {
  const configs = copilotConfigDirs();
  const fromConfigs = configs.flatMap((dir) => [
    ...copilotTree(path6.join(dir, "installed-plugins")),
    ...installsFromConfigFile(path6.join(dir, "config.json")),
    ...installsFromConfigFile(path6.join(dir, "settings.json")),
    ...marketplaceDirs(path6.join(dir, "settings.json"), dir).flatMap((folder2) => pluginsInFolder(folder2))
  ]);
  const cwd = launchCwd();
  const projectSettings = [path6.join(cwd, ".github", "copilot", "settings.json"), path6.join(cwd, ".github", "copilot", "settings.local.json")];
  const fromProject = projectSettings.flatMap((file) => [
    ...installsFromConfigFile(file),
    ...marketplaceDirs(file, cwd).flatMap((folder2) => pluginsInFolder(folder2))
  ]);
  const fromArgs = pluginDirsFromArgv().flatMap((dir) => pluginsInFolder(dir));
  return dedupeInstalls([...fromConfigs, ...fromProject, ...fromArgs]);
}
function devin() {
  const cache3 = path6.join(dataHome(), "devin", "cli", "plugins", "cache");
  const found = list(cache3).filter((name) => /telepathy/i.test(name)).flatMap(
    (name) => list(path6.join(cache3, name)).flatMap((version2) => {
      const dir = path6.join(cache3, name, version2);
      const manifest = readVersion(path6.join(dir, ".devin-plugin", "plugin.json"));
      return manifest ? [{ agent: "devin", version: manifest, dir }] : [];
    })
  );
  const newest = newestOf(found);
  return newest ? [newest] : [];
}
function antigravity() {
  const dirs = [
    path6.join(home(), ".gemini", "config", "plugins", "telepathy"),
    path6.join(home(), ".gemini", "antigravity-cli", "plugins", "telepathy")
  ];
  const found = dirs.flatMap((dir) => {
    const version2 = builtVersion(dir);
    return version2 ? [{ agent: "antigravity", version: version2, dir }] : [];
  });
  const newest = newestOf(found);
  return newest ? [newest] : [];
}
var kimiHome = () => process.env.KIMI_CODE_HOME || path6.join(home(), ".kimi-code");
function readKimiInstalled() {
  const file = readJson(path6.join(kimiHome(), "plugins", "installed.json"));
  if (!file || !Array.isArray(file.plugins)) return void 0;
  return { version: file.version ?? 1, plugins: file.plugins };
}
function kimi() {
  const entry = readKimiInstalled()?.plugins.find((plugin) => plugin?.id === "telepathy");
  if (!entry || typeof entry.root !== "string") return [];
  const version2 = readVersion(path6.join(entry.root, ".kimi-plugin", "plugin.json"));
  return version2 ? [{ agent: "kimi", version: version2, dir: entry.root }] : [];
}
function opencodeNpmCache() {
  const npm = path6.join(cacheHome(), "opencode", "npm");
  return list(npm).filter((name) => /telepathy/i.test(name)).flatMap((name) => list(path6.join(npm, name)).map((install) => path6.join(npm, name, install, "node_modules", "telepathy"))).filter((dir) => fs5.existsSync(path6.join(dir, "package.json")));
}
var isOpencodeNpmInstall = (install) => install.agent === "opencode" && install.dir.startsWith(path6.join(cacheHome(), "opencode", "npm") + path6.sep);
function packageCache(agent) {
  const packages = path6.join(cacheHome(), agent, "packages");
  const candidates = agent === "opencode" ? [...opencodeNpmCache(), ...list(packages).filter((name) => name.startsWith("telepathy@")).flatMap((name) => {
    const found2 = [];
    const walk = (dir, depth) => {
      if (fs5.existsSync(path6.join(dir, "node_modules", "telepathy", "package.json"))) found2.push(path6.join(dir, "node_modules", "telepathy"));
      else if (depth < 4) for (const sub of list(dir)) walk(path6.join(dir, sub), depth + 1);
    };
    walk(path6.join(packages, name), 0);
    return found2;
  })] : list(path6.join(packages, "git")).filter((name) => /telepathy/i.test(name) && !name.endsWith(".json")).map((name) => path6.join(packages, "git", name));
  const found = candidates.flatMap((dir) => {
    const version2 = readVersion(path6.join(dir, "package.json"));
    return version2 ? [{ agent, version: version2, dir }] : [];
  });
  const newest = newestOf(found);
  return newest ? [newest] : [];
}
function grok() {
  const root = path6.join(process.env.GROK_HOME || path6.join(home(), ".grok"), "installed-plugins");
  const registry2 = readJson(path6.join(root, "registry.json"));
  return Object.values(registry2?.repos ?? {}).flatMap((repo) => {
    if (!repo.plugins?.telepathy || !repo.path || path6.dirname(repo.path) !== root) return [];
    for (const dir of [repo.path, path6.join(repo.path, "plugin")]) {
      const manifest = readJson(path6.join(dir, ".grok-plugin/plugin.json"));
      if (manifest?.name === "telepathy" && manifest.version) return [{ agent: "grok", dir, version: manifest.version }];
    }
    return [];
  });
}
function cursor() {
  const cache3 = path6.join(home(), ".cursor", "plugins", "cache");
  return list(cache3).flatMap((marketplace) => {
    const parent = path6.join(cache3, marketplace, "telepathy");
    const newest = newestOf(list(parent).flatMap((hash) => {
      const dir = path6.join(parent, hash);
      const manifest = readJson(path6.join(dir, ".cursor-plugin/plugin.json"));
      return manifest?.name === "telepathy" && manifest.version ? [{ agent: "cursor", dir, marketplace, version: manifest.version }] : [];
    }));
    return newest ? [newest] : [];
  });
}
function findInstalls() {
  return [
    ...claude(),
    ...codex(),
    ...extension("qwen"),
    ...copilot(),
    ...grok(),
    ...cursor(),
    ...devin(),
    ...antigravity(),
    ...packageCache("opencode"),
    ...packageCache("kilo"),
    ...kimi(),
    ...buddy("codebuddy"),
    ...buddy("workbuddy")
  ];
}
function installsInScope(installs = findInstalls()) {
  const roots = isolatedStateRoots();
  if (!roots) return installs;
  return installs.filter((install) => inRoots(install.dir, roots));
}

// src/core/peers.ts
import { createHash } from "node:crypto";
import fs8 from "node:fs";
import os5 from "node:os";
import path9 from "node:path";

// src/core/version.ts
var VERSION = true ? "0.18.0" : "0.0.0-dev";

// src/core/moss.ts
import path7 from "node:path";

// src/core/proc.ts
import { execFileSync as execFileSync2 } from "node:child_process";
var cache;
var listing;
function withProcessSnapshot(read) {
  if (listing) return read();
  listing = processTable(0);
  try {
    return read();
  } finally {
    listing = void 0;
  }
}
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
    out = execFileSync2(psCommand(), ["-Ao", "pid=,ppid=,lstart=,comm="], {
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
    out = execFileSync2(psCommand(), ["-ww", "-Ao", "pid=,args="], {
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
    return execFileSync2(psCommand(), ["-ww", "-o", `${field}=`, "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }).trim();
  } catch {
    return void 0;
  }
}
function descendantPids(root) {
  if (!Number.isInteger(root) || root <= 0) return [];
  const table = processTable(0);
  const children = /* @__PURE__ */ new Map();
  for (const info of table.values()) {
    const list2 = children.get(info.ppid);
    if (list2) list2.push(info.pid);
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
var mossRecordFile = (id) => path7.join(peerDir(id), "moss.json");
var mossRecord = (id) => readJson(mossRecordFile(id));
var mossEngineFile = () => path7.join(stateDir(), "moss-engine.json");
var SHELL = /^-?(?:(?:ba|z|da|fi|tc|c|k)?sh|login|tmux|screen)$/;
var ACP = /(?:^|[^a-z])acp(?:[^a-z]|$)|\bagent stdio\b/i;
function runsInMoss(agent, pid) {
  if (agent === "moss") return false;
  const engine = readJson(mossEngineFile());
  if (!engine || typeof engine.pid !== "number" || !isStillSameProcess(engine.pid, engine.start)) return false;
  const table = processTable();
  const chain = [];
  for (let at = table.get(pid); at && at.pid !== engine.pid; at = table.get(at.ppid)) {
    if (chain.push(at) > 12 || at.ppid <= 1) return false;
  }
  if (!chain.length || chain.at(-1)?.ppid !== engine.pid) return false;
  const lines = commandLines();
  const args = (p) => lines.get(p.pid) ?? p.comm;
  if (chain.some((p) => SHELL.test(path7.basename(p.comm))) || !chain.some((p) => ACP.test(args(p)))) return false;
  return chain.slice(1).every((p) => ACP.test(args(p)) || isAgentProcess(agent, p.comm, () => args(p)) || args(p).includes(agent));
}

// src/core/codex-launch.ts
import { execFileSync as execFileSync3 } from "node:child_process";
import fs6 from "node:fs";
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
var INTERPRETERS2 = /* @__PURE__ */ new Set(["node", "nodejs", "bun", "deno", "python", "python3", "bash", "sh", "zsh", "env"]);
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
  if (!INTERPRETERS2.has(binName(exe))) return void 0;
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
    const raw = fs6.readFileSync(`/proc/${pid}/environ`);
    for (const entry of raw.toString("utf8").split("\0")) {
      if (!entry.startsWith("CODEX_HOME=")) continue;
      const home2 = entry.slice("CODEX_HOME=".length);
      return { home: home2 || void 0 };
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
    const out = execFileSync3(psCommand(), ["-ww", "-p", missing.join(","), "-E", "-o", "pid=,command="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, LC_ALL: "C" }
    });
    for (const line of out.split("\n")) {
      const match = /^\s*(\d+)\s+(.*)$/.exec(line);
      if (!match) continue;
      const home2 = /(?:^|\s)CODEX_HOME=(\S*)/.exec(match[2] ?? "");
      if (home2?.[1]) homes.set(Number(match[1]), home2[1]);
    }
  } catch {
  }
  return homes;
}
function processCwd(pid) {
  try {
    const cwd = fs6.readlinkSync(`/proc/${pid}/cwd`);
    if (cwd) return cwd;
  } catch {
  }
  try {
    const out = execFileSync3("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], {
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
  return !!exe && INTERPRETERS2.has(binName(exe));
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
      const list2 = wrappersOf.get(other.pid) ?? [];
      if (!list2.includes(proc.pid)) list2.push(proc.pid);
      wrappersOf.set(other.pid, list2);
    }
  }
  return procs.filter((proc) => !drop.has(proc.pid)).map((proc) => {
    const wrapperPids = wrappersOf.get(proc.pid);
    return wrapperPids?.length ? { ...proc, wrapperPids } : proc;
  });
}
function procsFromOverride(file) {
  try {
    const parsed = JSON.parse(fs6.readFileSync(file, "utf8"));
    if (!Array.isArray(parsed)) return [];
    const procs = [];
    for (const row of parsed) {
      if (!row || typeof row !== "object") continue;
      const rec = row;
      if (typeof rec.pid !== "number" || typeof rec.args !== "string") continue;
      const parent = typeof rec.parent === "string" ? rec.parent : void 0;
      const codexHome2 = typeof rec.codexHome === "string" && rec.codexHome ? rec.codexHome : void 0;
      if (!acceptTui(rec.args, parent)) continue;
      procs.push({
        pid: rec.pid,
        args: rec.args,
        cwd: typeof rec.cwd === "string" ? rec.cwd : void 0,
        start: typeof rec.start === "string" ? rec.start : void 0,
        codexHome: codexHome2,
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
import { execFileSync as execFileSync4 } from "node:child_process";
import fs7 from "node:fs";
import path8 from "node:path";
var locksDir = (codexHome2) => path8.join(codexHome2, "thread-writer-locks");
var cache2;
function heldLocks(dir, maxAgeMs = 1e3) {
  let files;
  try {
    files = fs7.readdirSync(dir).filter((f) => f.endsWith(".lock") && !f.startsWith("."));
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
        out = execFileSync4("lsof", ["-F", "n", "--", ...files], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      } catch (err) {
        const e = err;
        if (e.code === "ENOENT" || e.status !== 1) throw err;
        out = e.stdout ?? "";
      }
      held = new Set(
        out.split("\n").filter((l) => l.startsWith("n")).map((l) => path8.basename(l.slice(1)).replace(/\.lock$/, ""))
      );
    }
  } catch {
    held = void 0;
  }
  cache2 = { at: Date.now(), key, held };
  return held;
}
function codexThreadLoaded(codexHome2, threadId) {
  const dir = locksDir(codexHome2);
  if (!fs7.existsSync(dir)) return void 0;
  if (!fs7.existsSync(path8.join(dir, `${threadId}.lock`))) return false;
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
var ownersFile = (id) => path9.join(peerDir(id), "owners.json");
var linkFile = (agent, pid) => path9.join(peerDir(peerId(agent, pid)), "link.json");
var rememberedFile = (agent, sessionId) => path9.join(stateDir(), "identities", agent, `${sessionToken(sessionId)}.json`);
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
function linkedPeerId(agent, pid) {
  const link = readJson(linkFile(agent, pid));
  return typeof link?.id === "string" ? link.id : void 0;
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
var defaultCodexHome = () => configuredEnv("CODEX_HOME") || path9.join(os5.homedir(), ".codex");
var claudeConfigDir = () => process.env.CLAUDE_CONFIG_DIR || path9.join(os5.homedir(), ".claude");
function registerSession(agent, pid, fields2, id = sessionPeerId(agent, pid, fields2.sessionId)) {
  const file = path9.join(peerDir(id), "session.json");
  const previous = readJson(file);
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const owner = fields2.sessionId ? claimSessionOwner(id, pid) : true;
  const primary = fields2.sessionId ? sessionOwners(id)[0] : void 0;
  const record2 = {
    agent,
    pid: primary?.pid ?? pid,
    procStart: primary?.procStart ?? procStart(pid),
    ...fields2,
    startedAt: previous?.sessionId === fields2.sessionId && previous?.startedAt || now,
    updatedAt: now,
    surface: fields2.surface ?? previous?.surface,
    transcriptPath: fields2.transcriptPath ?? previous?.transcriptPath
  };
  if (previous?.exitedAt) dropInboxAfter(id, previous.exitedAt);
  writeJsonAtomic(file, record2);
  if (fields2.sessionId && sessionToken(fields2.sessionId)) {
    const key = sessionToken(fields2.sessionId);
    const carried = agent === "codex" ? carryLaunchedCodexName(fields2.sessionId) : void 0;
    rememberName(agent, fields2.sessionId, carried ?? displayName(agent, pid, key, fields2.cwd ?? previous?.cwd));
    if (peerId(agent, pid) !== id) {
      writeJsonAtomic(linkFile(agent, pid), { id });
      if (owner) moveInbox(peerId(agent, pid), id);
    }
    adoptHeldMessages(agent, id, fields2.sessionId);
  }
  return record2;
}
function notePeerExit(id, at = (/* @__PURE__ */ new Date()).toISOString()) {
  const session = readSession(id);
  if (!session || session.exitedAt) return;
  writeJsonAtomic(path9.join(peerDir(id), "session.json"), { ...session, exitedAt: at });
}
function dropInboxAfter(id, exitedAt) {
  const cutoff = Date.parse(exitedAt);
  if (Number.isNaN(cutoff)) return;
  let files = [];
  try {
    files = fs8.readdirSync(inboxDir(id));
  } catch {
    return;
  }
  for (const file of files) {
    const msg = readJson(path9.join(inboxDir(id), file));
    const sent = Date.parse(msg?.sentAt ?? "");
    if (Number.isNaN(sent) || sent <= cutoff) continue;
    try {
      fs8.rmSync(path9.join(inboxDir(id), file), { force: true });
    } catch {
    }
  }
}
function moveInbox(fromId, toId) {
  if (fromId === toId) return;
  let files = [];
  try {
    files = fs8.readdirSync(inboxDir(fromId));
  } catch {
    return;
  }
  for (const file of files) {
    try {
      fs8.renameSync(path9.join(inboxDir(fromId), file), path9.join(ensureDir(inboxDir(toId)), file));
    } catch {
    }
  }
}
var HOLD_MS = 60 * 6e4;
var SESSION_KEEP_MS = 24 * 60 * 6e4;
var SERVICE_SESSION_ACTIVE_MS = 12 * 60 * 6e4;
function lastActivity(id) {
  const times = [readSession(id)?.updatedAt, readJson(path9.join(peerDir(id), "status.json"))?.at];
  return Math.max(...times.map((t) => Date.parse(t ?? "")).filter((t) => !Number.isNaN(t)), 0);
}
function keepsSession(peer, now = Date.now()) {
  return !!peer && isSessionKeyed(peer) && now - lastActivity(peer.id) < SESSION_KEEP_MS;
}
function holdsUnread(id, now = Date.now()) {
  try {
    return fs8.readdirSync(inboxDir(id)).some((f) => now - fs8.statSync(path9.join(inboxDir(id), f)).mtimeMs < HOLD_MS);
  } catch {
    return false;
  }
}
function adoptHeldMessages(agent, selfId, sessionId) {
  let names;
  try {
    names = fs8.readdirSync(peersDir());
  } catch {
    return;
  }
  for (const name of names) {
    if (name === selfId || !name.startsWith(`${agent}-`)) continue;
    const old = readJson(path9.join(peerDir(name), "session.json"));
    if (old?.agent !== agent || old.sessionId !== sessionId || isPeerAlive(readPeer(name))) continue;
    let files = [];
    try {
      files = fs8.readdirSync(inboxDir(name));
    } catch {
    }
    for (const file of files) {
      try {
        fs8.renameSync(path9.join(inboxDir(name), file), path9.join(ensureDir(inboxDir(selfId)), file));
      } catch {
      }
    }
    fs8.rmSync(peerDir(name), { recursive: true, force: true });
  }
}
function readSession(id) {
  return readJson(path9.join(peerDir(id), "session.json"));
}
function slugify(value) {
  return value.normalize("NFKD").replace(new RegExp("(\\p{Script=Latin})\\p{M}+", "gu"), "$1").normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 40).replace(/[-.]+$/g, "");
}
function claudeSessionName(pid) {
  const record2 = readJson(path9.join(claudeConfigDir(), "sessions", `${pid}.json`));
  return typeof record2?.name === "string" && record2.name ? record2.name : void 0;
}
function codexThreadName(codexHome2, sessionId) {
  if (!sessionId) return void 0;
  let text;
  try {
    text = fs8.readFileSync(path9.join(codexHome2, "session_index.jsonl"), "utf8");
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
  const folder2 = cwd ? slugify(path9.basename(cwd)) : "";
  if (agent === "claude") return claudeSessionName(pid) || folder2 || `session-${pid}`;
  const k = /^\d+$/.test(key) ? Number(key) : key;
  return folder2 ? `${folder2}-${nameSuffix(agent, k)}` : `session-${key}`;
}
var isSessionKeyed = (peer) => {
  const token = sessionToken(peer.sessionId);
  return !!token && peer.id === peerId(peer.agent, token);
};
var isThreadKeyed = (peer) => peer.agent === "codex" && isSessionKeyed(peer);
function hostedSupervisorAlive(peer) {
  const rec = readJson(path9.join(peerDir(peer.id), "hosted.json"));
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
  const session = readJson(path9.join(dir, "session.json"));
  const presence = readJson(path9.join(dir, "presence.json"));
  const listener = readJson(path9.join(dir, "listener.json"));
  if (!session && !presence) return void 0;
  const pid = session?.pid ?? presence?.pid ?? Number(m[2]);
  const cwd = session?.cwd || presence?.cwd;
  const codexHome2 = session?.codexHome || presence?.codexHome || defaultCodexHome();
  const generated = displayName(agent, pid, m[2], cwd);
  const identity = readJson(path9.join(dir, "identity.json"));
  const stable = identity?.name && slugify(identity.name) === identity.name ? identity.name : void 0;
  const name = stable || rememberedName(agent, session?.sessionId) || generated;
  const sessionKeyed = !!session?.sessionId && m[2] === sessionToken(session.sessionId);
  const aliases = [
    cwd ? slugify(path9.basename(cwd)) : "",
    agent === "codex" ? slugify(codexThreadName(codexHome2, session?.sessionId) ?? "") : "",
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
    codexHome: codexHome2,
    name,
    address: `${agent}:${slugify(name) || id}`,
    stableName: stable,
    duplicate: sessionOwners(id).length > 1,
    hasListener: !!listener && isStillSameProcess(listener.pid, listener.procStart),
    hasServer: !!presence && isStillSameProcess(presence.serverPid, void 0),
    version: presence?.version,
    hookRan: session?.source === "hook",
    toolHookRan: fs8.existsSync(path9.join(dir, "tool-hook.json")),
    aliases: [...new Set(aliases)].filter((a) => a && a !== slugify(name))
  };
}
function listPeers() {
  observeLaunchedCodex();
  let names = [];
  try {
    names = fs8.readdirSync(peersDir());
  } catch {
    return [];
  }
  const peers = [];
  for (const name of names.sort()) {
    const m = PEER_DIR_RE.exec(name);
    if (!m) continue;
    const peer = readPeer(name);
    const pid = peer?.pid ?? (/^\d+$/.test(m[2]) ? Number(m[2]) : void 0);
    if (pid === void 0) continue;
    if (peer ? !isPeerAlive(peer) : !isStillSameProcess(pid, void 0)) {
      if (peer) notePeerExit(name);
      if (!holdsUnread(name) && !keepsSession(peer)) fs8.rmSync(peerDir(name), { recursive: true, force: true });
      continue;
    }
    if (peer && !runsInMoss(peer.agent, peer.pid)) peers.push(peer);
  }
  const threads = new Set(peers.filter(isThreadKeyed).map((p) => p.sessionId));
  const ids = new Set(peers.map((p) => p.id));
  return peers.filter((p) => {
    if (p.agent === "codex" && !isThreadKeyed(p) && !!p.sessionId && threads.has(p.sessionId)) return false;
    const link = readJson(path9.join(peerDir(p.id), "link.json"));
    if (typeof link?.id === "string" && link.id !== p.id && ids.has(link.id)) return false;
    return p.agent !== "codex" || isThreadKeyed(p) || !!p.sessionId && !threads.has(p.sessionId) || isLaunchedCodexTui(p);
  });
}
function isLaunchedCodexTui(peer) {
  return peer.agent === "codex" && !peer.sessionId && readSession(peer.id)?.source === "process";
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
function observeLaunchedCodex() {
  for (const proc of codexTuiProcesses()) {
    if (!isStillSameProcess(proc.pid, proc.start)) continue;
    const launch = codexTuiLaunch(proc.args);
    if (!launch) continue;
    const cwd = proc.cwd || processCwd(proc.pid);
    if (launch.threadId && sessionToken(launch.threadId)) {
      observeResumedCodex(proc, launch.threadId, cwd);
      continue;
    }
    observeUnpromptedCodex(proc, cwd);
  }
}
function observeResumedCodex(proc, threadId, cwd) {
  const id = sessionPeerId("codex", proc.pid, threadId);
  const existing = readSession(id);
  const hostAlive = !!existing && isStillSameProcess(existing.pid, existing.procStart);
  const home2 = proc.codexHome ?? existing?.codexHome ?? defaultCodexHome();
  if (!existing?.sessionId || !hostAlive || proc.codexHome && existing.codexHome !== proc.codexHome) {
    registerSession("codex", proc.pid, {
      sessionId: threadId,
      cwd: cwd ?? existing?.cwd,
      source: existing?.source === "hook" || existing?.source === "meta" ? existing.source : "process",
      codexHome: home2
    });
  }
  if (peerId("codex", proc.pid) !== id) writeJsonAtomic(linkFile("codex", proc.pid), { id });
  linkCodexWrappers(proc, id);
}
function linkCodexWrappers(proc, id) {
  for (const wrapperPid of proc.wrapperPids ?? []) {
    const wrapperId = peerId("codex", wrapperPid);
    if (wrapperId === id) continue;
    if (!fs8.existsSync(path9.join(peerDir(wrapperId), "session.json"))) continue;
    writeJsonAtomic(linkFile("codex", wrapperPid), { id });
  }
}
function observeUnpromptedCodex(proc, cwd) {
  const id = peerId("codex", proc.pid);
  const link = linkedPeerId("codex", proc.pid);
  if (link && link !== id) {
    const linked = readPeer(link);
    if (linked && isPeerAlive(linked)) return;
  }
  const existing = readSession(id);
  const home2 = proc.codexHome || existing?.codexHome || defaultCodexHome();
  if (existing?.source === "process" && existing.pid === proc.pid && isStillSameProcess(proc.pid, existing.procStart) && existing.codexHome === home2 && (existing.cwd || !cwd)) {
    linkCodexWrappers(proc, id);
    return;
  }
  registerSession("codex", proc.pid, { cwd, source: "process", codexHome: home2 });
  linkCodexWrappers(proc, id);
}

// src/cli/launch.ts
function pluginInstalled(agent) {
  const installs = agent === "copilot" ? findInstalls() : installsInScope();
  if (agent === "grok" || agent === "cursor") return installs.some((install) => install.agent === "claude");
  return installs.some((install) => install.agent === agent);
}
function launchEnv(agent, name) {
  const env = { ...process.env, TELEPATHY_HOME: stateDir() };
  if (name && pluginInstalled(agent)) {
    const slug = slugify(name);
    if (slug) env.TELEPATHY_NAME = slug;
  }
  if (agent === "claude") pointClaudeAtScopedPlugin(env);
  return env;
}
function pointClaudeAtScopedPlugin(env) {
  if (!isolatedStateRoots()) return;
  const install = installsInScope().find((item) => item.agent === "claude");
  if (!install) return;
  const dirs = (env.CLAUDE_CODE_PLUGIN_DIRS ?? "").split(path10.delimiter).filter(Boolean);
  if (!dirs.includes(install.dir)) env.CLAUDE_CODE_PLUGIN_DIRS = [install.dir, ...dirs].join(path10.delimiter);
}

// src/core/plugin-files.ts
import fs9 from "node:fs";
import os6 from "node:os";
import path11 from "node:path";
var errorText = (err) => err instanceof Error ? err.message : String(err);
function installedCopy(previous, installs = installsInScope()) {
  const app = (i) => i.agent === "workbuddy" ? path11.resolve(i.dir).split(path11.join("plugins", "cache"))[0] : "";
  const candidates = installs.filter((i) => i.agent === previous.agent && i.marketplace === previous.marketplace && app(i) === app(previous));
  return candidates.find((i) => path11.resolve(i.dir) === path11.resolve(previous.dir)) ?? (candidates.length === 1 ? candidates[0] : void 0);
}
var runtimeFiles = [
  "dist/server.mjs",
  "dist/hook.mjs",
  "dist/agent.mjs",
  "dist/web.mjs",
  "dist/opencode.mjs",
  "plugin/dist/server.mjs",
  "plugin/dist/agent.mjs",
  "plugin/dist/opencode.mjs",
  "plugin/dist/web.mjs"
];
function verifyReplacement(install, target) {
  const files = runtimeFiles.filter((file) => fs9.existsSync(path11.join(install.dir, file)));
  return (next) => {
    if (!next || !fs9.existsSync(next.dir)) throw new Error("plugin missing after update");
    if (!isNewer(next.version, install.version) || target && isNewer(target, next.version)) {
      throw new Error("found " + next.version + " after update, expected " + (target ?? "a newer version"));
    }
    for (const file of files) {
      const stat = fs9.statSync(path11.join(next.dir, file), { throwIfNoEntry: false });
      if (!stat?.isFile() || !stat.size) throw new Error("incomplete plugin, missing " + file);
    }
    if (install.agent === "codex" && files.length) {
      const manifest = readJson(path11.join(next.dir, ".codex-plugin/plugin.json"));
      if (manifest?.version !== next.version) throw new Error("Codex manifest does not match the installed version");
    }
  };
}
var version = /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/;
var copy = (src, dest) => fs9.cpSync(src, dest, { recursive: true, verbatimSymlinks: true, force: false, errorOnExist: true });
var folder = (dir) => fs9.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() === true;
function swapFolder(src, dest, verify) {
  const parent = ensureDir(path11.dirname(dest));
  const temp = fs9.mkdtempSync(path11.join(parent, ".tp-swap-"));
  const next = path11.join(temp, "next");
  const prior = path11.join(temp, "prior");
  try {
    copy(src, next);
    if (fs9.existsSync(dest)) fs9.renameSync(dest, prior);
    try {
      fs9.renameSync(next, dest);
      verify?.();
    } catch (err) {
      if (!fs9.existsSync(next) && fs9.existsSync(dest)) fs9.renameSync(dest, next);
      if (fs9.existsSync(prior)) fs9.renameSync(prior, dest);
      throw err;
    }
    fs9.rmSync(prior, { recursive: true, force: true });
  } finally {
    if (!fs9.existsSync(prior)) fs9.rmSync(temp, { recursive: true, force: true });
  }
}
function managed(install) {
  const { dir, agent } = install;
  if (!folder(dir) || outsideIsolatedHome(dir)) return;
  if (agent === "qwen" || agent === "antigravity") return "fixed";
  if (agent === "copilot" && path11.basename(dir) === "telepathy" && path11.basename(path11.dirname(path11.dirname(dir))) === "installed-plugins") return "fixed";
  if (agent === "grok") {
    const repo = path11.basename(dir) === "plugin" ? path11.dirname(dir) : dir;
    if (path11.basename(path11.dirname(repo)) === "installed-plugins") return "fixed";
  }
  if (agent === "cursor" && path11.basename(path11.dirname(dir)) === "telepathy") return "versions";
  if (!version.test(path11.basename(dir))) return;
  const parent = path11.dirname(dir);
  if (agent === "devin" && /telepathy/i.test(path11.basename(parent))) return "versions";
  if (agent === "codex" && path11.basename(parent) === "telepathy") return "versions";
  if ((agent === "codebuddy" || agent === "workbuddy") && path11.basename(parent) === "telepathy" && path11.basename(path11.dirname(path11.dirname(parent))) === "cache") return "versions";
  if (agent === "claude") {
    const cache3 = path11.join(process.env.CLAUDE_CONFIG_DIR || path11.join(os6.homedir(), ".claude"), "plugins", "cache");
    if (path11.basename(parent) === "telepathy" && path11.dirname(path11.dirname(parent)) === cache3) return "versions";
  }
}
async function protectPlugin(install, target, change) {
  const mode = managed(install);
  const verify = verifyReplacement(install, target);
  const parent = path11.dirname(install.dir);
  const saved = /* @__PURE__ */ new Map();
  const isRelease = (name) => install.agent === "cursor" ? /^[a-f0-9]{40}$/i.test(name) : version.test(name);
  const root = fs9.mkdtempSync(path11.join(ensureDir(stateDir()), "update-"));
  const registry2 = path11.join(process.env.CLAUDE_CONFIG_DIR || path11.join(os6.homedir(), ".claude"), "plugins/installed_plugins.json");
  const key = "telepathy@" + install.marketplace;
  const entry = mode && install.agent === "claude" ? readJson(registry2)?.plugins?.[key] : void 0;
  let preserve = false;
  try {
    const versions = mode === "versions" ? fs9.readdirSync(parent).filter(isRelease) : [];
    const dirs = mode === "fixed" ? [install.dir] : versions.map((name) => path11.join(parent, name));
    for (const dir of dirs) {
      if (!folder(dir)) continue;
      const to = path11.join(root, String(saved.size));
      copy(dir, to);
      saved.set(dir, to);
    }
    let result;
    try {
      result = await change();
      if (result.ok) verify(installedCopy(install));
    } catch (e) {
      result = { ok: false, output: errorText(e) };
    }
    try {
      if (!result.ok && mode === "versions" && folder(parent)) {
        for (const v of fs9.readdirSync(parent)) {
          if (!isRelease(v) || versions.includes(v)) continue;
          const dir = path11.join(parent, v);
          if (folder(dir)) fs9.rmSync(dir, { recursive: true, force: true });
        }
      }
      for (const [dir, backup] of saved) {
        if (!fs9.existsSync(dir) || !result.ok && !result.held && dir === install.dir) {
          swapFolder(backup, dir);
        } else if (mode === "versions" && folder(dir)) {
          for (const file of runtimeFiles) {
            const source = path11.join(backup, file);
            const dest = path11.join(dir, file);
            if (fs9.existsSync(source) && !fs9.existsSync(dest)) {
              ensureDir(path11.dirname(dest));
              fs9.copyFileSync(source, dest, fs9.constants.COPYFILE_EXCL);
            }
          }
        }
      }
      if (!result.ok && entry && !outsideIsolatedHome(registry2)) {
        const current = readJson(registry2);
        if (current?.plugins && JSON.stringify(current.plugins[key]) !== JSON.stringify(entry)) {
          current.plugins[key] = entry;
          writeJsonAtomic(registry2, current);
        }
      }
    } catch (e) {
      preserve = true;
      throw new Error("could not restore plugin files (" + errorText(e) + "), backup kept in " + root);
    }
    return result;
  } finally {
    if (!preserve) fs9.rmSync(root, { force: true, recursive: true });
  }
}

// src/cli-self-update.ts
var PACKAGE = "telepathy-cli";
var registry = () => (process.env.TELEPATHY_NPM_REGISTRY || "https://registry.npmjs.org").replace(/\/$/, "");
var manifestOf = (dir) => JSON.parse(fs10.readFileSync(path12.join(dir, "package.json"), "utf8"));
function globalPackageDir(name) {
  if (inTestSandbox()) {
    const npm = resolveOnPath("npm");
    if (!npm || !isolatedStateRoots() || outsideIsolatedHome(npm) || sandboxSpawnBlock("npm")) return void 0;
  }
  let root;
  try {
    root = execFileSync5("npm", ["root", "-g"], { encoding: "utf8", timeout: 15e3, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return void 0;
  }
  const dir = path12.join(root, name);
  try {
    return manifestOf(dir).name === name && !outsideIsolatedHome(dir) && fs10.lstatSync(dir).isDirectory() ? dir : void 0;
  } catch {
    return void 0;
  }
}
var globalCliDir = () => globalPackageDir(PACKAGE);
function installedVersion(dir) {
  try {
    const { version: version2 } = manifestOf(dir);
    return typeof version2 === "string" ? version2 : void 0;
  } catch {
    return void 0;
  }
}
async function latestVersion(name) {
  const res = await fetch(`${registry()}/${name.replace("/", "%2f")}/latest`, { signal: AbortSignal.timeout(8e3), headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`npm registry returned ${res.status}`);
  const version2 = (await res.json()).version;
  if (typeof version2 !== "string" || !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(version2)) throw new Error(`npm registry has no version for ${name}`);
  return version2.trim();
}
async function updateGlobalPackage(dir, name, label, check, tryOut = async () => {
}, dryRun = false) {
  const current = installedVersion(dir);
  let latest;
  try {
    latest = await latestVersion(name);
  } catch (err) {
    return { ok: false, line: `${label}: could not check npm (${err.message})` };
  }
  if (current && !isNewer(latest, current)) return { ok: true, line: `${label}: ${current}, current` };
  if (dryRun) return { ok: true, changed: true, line: `${label}: \`npm install -g ${name}@${latest}\` (installed ${current ?? "unknown"})` };
  let stage;
  try {
    stage = fs10.mkdtempSync(path12.join(path12.dirname(dir), `.${path12.basename(name)}-`));
    const result = await runHarnessCommand({
      cmd: "npm",
      args: ["install", "-g", `${name}@${latest}`, "--prefix", stage, "--ignore-scripts", "--no-fund", "--no-audit", "--registry", registry()]
    });
    if (!result.ok) throw new Error(result.output.trim().split("\n").at(-1) || "npm install failed");
    const next = path12.join(stage, process.platform === "win32" ? "" : "lib", "node_modules", name);
    check(next, latest);
    await tryOut(next);
    swapFolder(next, dir, () => check(dir, latest));
    return { ok: true, changed: true, line: `${label}: ${current ?? "unknown"} \u2192 ${latest}` };
  } catch (err) {
    return { ok: false, line: `${label}: update failed (${errorText(err)})` };
  } finally {
    if (stage) fs10.rmSync(stage, { recursive: true, force: true });
  }
}
async function updateGlobalCli(options = {}) {
  const dir = globalCliDir();
  if (!dir) return void 0;
  return updateGlobalPackage(dir, PACKAGE, "telepathy CLI", (d, latest) => {
    const pkg = manifestOf(d);
    if (pkg.name !== PACKAGE || pkg.version !== latest || pkg.bin?.telepathy !== "dist/telepathy.mjs" || Object.keys(pkg.dependencies ?? {}).length) throw new Error("unexpected CLI package layout");
    const entry = path12.join(d, "dist/telepathy.mjs");
    if (!fs10.lstatSync(entry).isFile()) throw new Error("missing CLI bundle");
    const reported = execFileSync5(process.execPath, [entry, "--version"], {
      env: { ...process.env, TELEPATHY_AUTO_UPDATE: "0" },
      encoding: "utf8",
      timeout: 15e3,
      stdio: ["ignore", "pipe", "ignore"]
    });
    if (reported.trim() !== latest) throw new Error("CLI version verification failed");
  }, void 0, options.dryRun);
}
function answersInitialize(entry, harness) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, ...harness.acp?.args ?? []], {
      env: { ...withoutSessionMarkers(launchEnv(harness.agent)), TELEPATHY_DISABLED: "1", TELEPATHY_AUTO_UPDATE: "0" },
      stdio: ["pipe", "pipe", "ignore"]
    });
    const done = (err) => {
      clearTimeout(timer);
      child.kill();
      if (err) reject(err);
      else resolve();
    };
    const timer = setTimeout(() => done(new Error("the new version did not answer")), 2e4);
    let out = "";
    child.stdout.on("data", (data) => {
      out += data;
      for (const line of out.split("\n").slice(0, -1)) {
        try {
          const message = JSON.parse(line);
          if (message.id === 1) return done(message.result ? void 0 : new Error("the new version refused to start"));
        } catch {
        }
      }
      out = out.slice(out.lastIndexOf("\n") + 1);
    });
    child.stdin.on("error", () => {
    });
    child.on("error", done);
    child.on("exit", () => done(new Error("the new version did not start")));
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } }) + "\n");
  });
}
async function updateAdapter(harness, options = {}) {
  const { acp } = harness;
  const name = acp?.adapter ? acp.installHint?.split(" ").at(-1) : void 0;
  if (!acp || !name) return void 0;
  const running = binPath(acp.bin);
  const dir = running && globalPackageDir(name);
  if (!dir || !running.startsWith(fs10.realpathSync(dir) + path12.sep)) return void 0;
  const entryOf = (d) => manifestOf(d).bin?.[acp.bin];
  const entry = entryOf(dir);
  if (typeof entry !== "string") return void 0;
  return updateGlobalPackage(dir, name, `${agentLabel(harness.agent)} adapter`, (d, latest) => {
    const pkg = manifestOf(d);
    if (pkg.name !== name || pkg.version !== latest || entryOf(d) !== entry) throw new Error(`the package changed its layout; run \`${acp.installHint}@latest\``);
    if (!fs10.statSync(path12.join(d, entry)).isFile()) throw new Error("its program is missing");
  }, (d) => answersInitialize(path12.join(d, entry), harness), options.dryRun);
}

// src/core/codex-hooks.ts
import { spawn as spawn4 } from "node:child_process";
import os7 from "node:os";

// src/acp/failure.ts
var record = (value) => value && typeof value === "object" && !Array.isArray(value) ? value : {};
var words = (value) => typeof value === "string" && value.trim() ? value.trim() : void 0;
var GENERIC = /^(?:internal|server|unknown) error\.?$/i;
function rpcErrorText(error) {
  const message = words(error.message);
  if (message && !GENERIC.test(message)) return message;
  const data = record(error.data);
  return words(error.data) ?? words(data.message) ?? words(data.details) ?? words(record(data.error).message) ?? message ?? "request failed";
}

// src/acp/rpc.ts
var LineRpc = class {
  nextId = 1;
  buf = "";
  pending = /* @__PURE__ */ new Map();
  child;
  onRequest;
  onNotification;
  constructor(child, onRequest, onNotification) {
    this.child = child;
    this.onRequest = onRequest;
    this.onNotification = onNotification;
    child.stdout?.setEncoding("utf8").on("data", (chunk) => this.feed(chunk));
    child.on("exit", () => this.failAll("agent exited"));
    child.on("error", (err) => this.failAll(err.message));
  }
  request(method, params, timeoutMs2) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs2 && setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`${method} timed out. The adapter did not confirm the change.`));
      }, timeoutMs2).unref();
      this.pending.set(id, {
        resolve: (value) => {
          if (timer) clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          if (timer) clearTimeout(timer);
          reject(error);
        }
      });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }
  notify(method, params) {
    this.send({ jsonrpc: "2.0", method, params });
  }
  respond(id, result) {
    this.send({ jsonrpc: "2.0", id, result });
  }
  fail(id, message) {
    this.send({ jsonrpc: "2.0", id, error: { code: -32e3, message } });
  }
  send(msg) {
    if (!this.child.stdin?.writable) {
      this.failAll("agent stdin is closed");
      return;
    }
    this.child.stdin.write(JSON.stringify(msg) + "\n");
  }
  failAll(message) {
    for (const waiter of this.pending.values()) waiter.reject(new Error(message));
    this.pending.clear();
  }
  feed(text) {
    this.buf += text;
    for (; ; ) {
      const nl = this.buf.indexOf("\n");
      if (nl < 0) break;
      const line = this.buf.slice(0, nl).trim();
      this.buf = this.buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.method && msg.id !== void 0) {
        void Promise.resolve(this.onRequest(msg.method, msg.params, msg.id)).catch((err) => this.fail(msg.id, err.message));
      } else if (msg.method) {
        this.onNotification(msg.method, msg.params);
      } else if (msg.id !== void 0) {
        const waiter = this.pending.get(msg.id);
        if (!waiter) continue;
        this.pending.delete(msg.id);
        if (msg.error) waiter.reject(new Error(rpcErrorText(msg.error)));
        else waiter.resolve(msg.result);
      }
    }
  }
};

// src/core/codex-daemon.ts
import { spawn as spawn2 } from "node:child_process";
import crypto from "node:crypto";
function clientFrame(text) {
  const payload = Buffer.from(text, "utf8");
  const mask = crypto.randomBytes(4);
  let header;
  if (payload.length < 126) {
    header = Buffer.from([129, 128 | payload.length]);
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 129;
    header[1] = 128 | 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 129;
    header[1] = 128 | 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  const masked = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i % 4];
  return Buffer.concat([header, mask, masked]);
}
function withCodexDaemon(bin, env, timeoutMs2, fn) {
  return new Promise((resolve, reject) => {
    const child = spawn2(bin, ["app-server", "proxy"], { env, stdio: ["pipe", "pipe", "pipe"] });
    child.stdin.on("error", () => {
    });
    let stderr = "";
    let settled = false;
    let nextId = 0;
    const pending = /* @__PURE__ */ new Map();
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const waiter of pending.values()) waiter.reject(err ?? new Error("closed"));
      pending.clear();
      child.kill();
      if (err) reject(err);
      else resolve(value);
    };
    const timer = setTimeout(() => finish(new Error("Codex's background server did not answer")), timeoutMs2);
    child.on("error", (err) => finish(err));
    child.on("exit", () => finish(new Error(stderr.trim().split("\n").at(-1) || "Codex's background server is not running")));
    child.stderr.on("data", (d) => stderr += String(d));
    const write = (msg) => child.stdin.write(clientFrame(JSON.stringify({ jsonrpc: "2.0", ...msg })));
    const rpc = {
      request: (method, params) => new Promise((resolveRequest, rejectRequest) => {
        const id = nextId++;
        pending.set(id, { resolve: resolveRequest, reject: rejectRequest });
        write({ id, method, ...params === void 0 ? {} : { params } });
      }),
      notify: (method, params) => write({ method, ...params === void 0 ? {} : { params } })
    };
    const onMessage = (msg) => {
      if (typeof msg.id !== "number" || msg.method !== void 0) return;
      const waiter = pending.get(msg.id);
      if (!waiter) return;
      pending.delete(msg.id);
      if (msg.error) waiter.reject(new Error(msg.error.message ?? "request failed"));
      else waiter.resolve(msg.result);
    };
    let buf = Buffer.alloc(0);
    let upgraded = false;
    child.stdout.on("data", (data) => {
      buf = Buffer.concat([buf, data]);
      if (!upgraded) {
        const end = buf.indexOf("\r\n\r\n");
        if (end < 0) return;
        const status = buf.subarray(0, end).toString("latin1").split("\r\n")[0];
        if (!/^HTTP\/1\.1 101/.test(status)) return finish(new Error(`Codex's background server refused the connection (${status})`));
        buf = buf.subarray(end + 4);
        upgraded = true;
        void (async () => {
          await rpc.request("initialize", { clientInfo: { name: "telepathy", version: VERSION }, capabilities: { experimentalApi: true } });
          rpc.notify("initialized");
          return fn(rpc);
        })().then(
          (value) => finish(void 0, value),
          (err) => finish(err instanceof Error ? err : new Error(String(err)))
        );
      }
      while (buf.length >= 2) {
        let len = buf[1] & 127;
        let offset = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          offset = 10;
        }
        if (buf.length < offset + len) return;
        const opcode = buf[0] & 15;
        const payload = buf.subarray(offset, offset + len).toString("utf8");
        buf = buf.subarray(offset + len);
        if (opcode === 8) return finish(new Error("Codex's background server closed the connection"));
        if (opcode !== 1) continue;
        try {
          onMessage(JSON.parse(payload));
        } catch {
        }
      }
    });
    child.stdin.write(
      `GET / HTTP/1.1\r
Host: localhost\r
Upgrade: websocket\r
Connection: Upgrade\r
Sec-WebSocket-Key: ${crypto.randomBytes(16).toString("base64")}\r
Sec-WebSocket-Version: 13\r
\r
`
    );
  });
}

// src/core/gatekeeper.ts
import { execFileSync as execFileSync6, spawn as spawn3 } from "node:child_process";
import fs11 from "node:fs";
import path13 from "node:path";
var USER_APPROVED = 64;
var probeMs = () => envDurationMs("TELEPATHY_GATEKEEPER_PROBE_MS", 15e3);
function executablePath(cmd, env = process.env) {
  const candidates = cmd.includes("/") ? [cmd] : (env.PATH ?? "").split(path13.delimiter).filter(Boolean).map((dir) => path13.join(dir, cmd));
  for (const file of candidates) {
    try {
      fs11.accessSync(file, fs11.constants.X_OK);
      if (fs11.statSync(file).isFile()) return fs11.realpathSync(file);
    } catch {
    }
  }
  return void 0;
}
function unapprovedDownload(cmd, env = process.env) {
  if (process.platform !== "darwin") return void 0;
  const file = executablePath(cmd, env);
  if (!file) return void 0;
  let value;
  try {
    value = execFileSync6("/usr/bin/xattr", ["-p", "com.apple.quarantine", file], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5e3 });
  } catch {
    return void 0;
  }
  const flags = Number.parseInt(value.trim().split(";")[0] ?? "", 16);
  return Number.isFinite(flags) && (flags & USER_APPROVED) === 0 ? file : void 0;
}
var probes = /* @__PURE__ */ new Map();
function doesNotAnswer(file) {
  let probe = probes.get(file);
  if (!probe) {
    probe = new Promise((resolve) => {
      const child = spawn3(file, ["--version"], { stdio: "ignore" });
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve(true);
      }, probeMs());
      const done = () => {
        clearTimeout(timer);
        resolve(false);
      };
      child.on("exit", done);
      child.on("error", done);
    });
    probes.set(file, probe);
  }
  return probe;
}
async function gatekeeperHold(cmd, env = process.env) {
  const file = unapprovedDownload(cmd, env);
  if (!file || !sandboxAllowsExecutable(file)) return void 0;
  return await doesNotAnswer(file) ? file : void 0;
}
var shellWord = (file) => /^[\w@%+=:,./-]+$/.test(file) ? file : `'${file.replace(/'/g, `'\\''`)}'`;
function heldNote(cmd, file) {
  return `\`${cmd}\` didn't start within ${Math.max(1, Math.round(probeMs() / 1e3))}s, and ${file} still has the quarantine flag it was downloaded with, so macOS is most likely holding it for an approval on this Mac's screen. Run \`${cmd} --version\` in Terminal on this Mac and click Open if macOS asks, or clear the flag with \`xattr -d com.apple.quarantine ${shellWord(file)}\`.`;
}

// src/core/codex-hooks.ts
var timeoutMs = () => {
  const raw = Number(process.env.TELEPATHY_CODEX_HOOKS_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 3e4;
};
function codexBlocked() {
  const blocked = sandboxSpawnBlock("codex");
  if (blocked) return blocked;
  if (inTestSandbox()) {
    const home2 = configuredEnv("CODEX_HOME");
    if (!home2 || outsideIsolatedHome(home2)) return `refusing to run codex outside the test sandbox (${home2 ?? "CODEX_HOME unset"})`;
  }
  return void 0;
}
async function withCodex(fn, onVia, limit = timeoutMs()) {
  const blocked = codexBlocked();
  if (blocked) throw new Error(blocked);
  const held = await gatekeeperHold("codex");
  if (held) throw new Error(heldNote("codex", held));
  let reached = false;
  try {
    return await withCodexDaemon("codex", process.env, Math.min(limit, 1e4), (rpc) => {
      reached = true;
      onVia?.("daemon");
      return fn(rpc);
    });
  } catch (err) {
    if (reached) throw err;
    onVia?.("app-server");
    return withAppServer(fn, limit);
  }
}
async function withAppServer(fn, limit) {
  const blocked = codexBlocked();
  if (blocked) throw new Error(blocked);
  const held = await gatekeeperHold("codex");
  if (held) throw new Error(heldNote("codex", held));
  const child = spawn4("codex", ["app-server"], { cwd: os7.homedir(), stdio: ["pipe", "pipe", "ignore"] });
  child.stdin.on("error", () => {
  });
  const rpc = new LineRpc(
    child,
    (method, _params, id) => rpc.fail(id, `telepathy does not handle ${method}`),
    () => {
    }
  );
  let timer;
  const failed = new Promise((_, reject) => {
    child.on("error", (err) => {
      reject(err.code === "ENOENT" ? new Error("`codex` is not on PATH") : err);
    });
    timer = setTimeout(() => reject(new Error(`codex app-server did not answer within ${Math.round(limit / 1e3)}s`)), limit);
  });
  const work = (async () => {
    await rpc.request("initialize", { clientInfo: { name: "telepathy", version: VERSION }, capabilities: { experimentalApi: true } });
    rpc.notify("initialized");
    return fn(rpc);
  })();
  try {
    return await Promise.race([work, failed]);
  } finally {
    if (timer) clearTimeout(timer);
    child.stdin.end();
    if (child.exitCode === null) child.kill("SIGTERM");
  }
}
var isTelepathy = (hook) => typeof hook.pluginId === "string" && hook.pluginId.startsWith("telepathy@");
async function listHooks(rpc) {
  const result = await rpc.request("hooks/list", { cwds: [os7.homedir()] });
  const seen = /* @__PURE__ */ new Map();
  for (const entry of result?.data ?? []) {
    for (const raw of entry.hooks ?? []) {
      const hook = raw;
      if (!isTelepathy(hook) || typeof hook.key !== "string" || typeof hook.currentHash !== "string") continue;
      seen.set(hook.key, {
        key: hook.key,
        pluginId: hook.pluginId,
        eventName: String(hook.eventName ?? ""),
        trustStatus: hook.trustStatus ?? "untrusted",
        currentHash: hook.currentHash
      });
    }
  }
  return [...seen.values()];
}
async function trustTelepathyCodexHooks(statuses) {
  let via;
  try {
    const result = await withCodex(async (rpc) => {
      const hooks = await listHooks(rpc);
      const due = hooks.filter((hook) => statuses.includes(hook.trustStatus));
      const left = hooks.filter((hook) => !due.includes(hook));
      if (!due.length) return { trusted: [], left };
      const value = Object.fromEntries(due.map((hook) => [hook.key, { trusted_hash: hook.currentHash }]));
      await rpc.request("config/batchWrite", { edits: [{ keyPath: "hooks.state", value, mergeStrategy: "upsert" }], reloadUserConfig: true });
      const after = await listHooks(rpc);
      const trusted = due.filter((hook) => after.find((next) => next.key === hook.key)?.trustStatus === "trusted");
      const missed = due.filter((hook) => !trusted.includes(hook));
      if (missed.length) {
        return { trusted, left: [...left, ...missed], error: `Codex still shows ${missed.map((h) => h.eventName || h.key).join(", ")} as not trusted` };
      }
      return { trusted, left };
    }, (path20) => via = path20);
    return { ...result, via };
  } catch (err) {
    return { trusted: [], left: [], error: err.message };
  }
}

// src/core/codex-plugin.ts
import fs13 from "node:fs";
import os8 from "node:os";
import path15 from "node:path";

// src/core/codex-activity.ts
import fs12 from "node:fs";
import path14 from "node:path";
var TAIL_STEPS = [1024 * 1024, 16 * 1024 * 1024];
function findRollout(codexHome2, threadId) {
  const isRollout = (f) => f.startsWith("rollout-") && (f.endsWith(`-${threadId}.jsonl`) || f.includes(`-${threadId}_`) && f.endsWith(".jsonl"));
  const sorted = (dir) => {
    try {
      return fs12.readdirSync(dir).sort().reverse();
    } catch {
      return [];
    }
  };
  const root = path14.join(codexHome2, "sessions");
  for (const year of sorted(root)) {
    for (const month of sorted(path14.join(root, year))) {
      for (const day of sorted(path14.join(root, year, month))) {
        const dir = path14.join(root, year, month, day);
        const file = sorted(dir).find(isRollout);
        if (file) return path14.join(dir, file);
      }
    }
  }
  return void 0;
}

// src/core/codex-plugin.ts
var REPO2 = "Winterrks/telepathy";
var DAY_MS = 24 * 60 * 60 * 1e3;
var MAX_WAIT_MS = 7 * DAY_MS;
var codexHome = () => configuredEnv("CODEX_HOME") || path15.join(os8.homedir(), ".codex");
var waitFile = () => path15.join(stateDir(), "codex-waits.json");
var tagOf = (version2) => `v${version2}`;
function releaseSource(marketplace) {
  let config;
  try {
    config = fs13.readFileSync(path15.join(codexHome(), "config.toml"), "utf8");
  } catch {
    return void 0;
  }
  const lines = config.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === `[marketplaces.${marketplace}]` || line.trim() === `[marketplaces."${marketplace}"]`);
  if (start < 0) return void 0;
  const value = (key) => {
    for (const line of lines.slice(start + 1)) {
      if (/^\s*\[/.test(line)) return void 0;
      const match = /^\s*([\w-]+)\s*=\s*["']([^"']*)["']/.exec(line);
      if (match?.[1] === key) return match[2];
    }
    return void 0;
  };
  if (!new RegExp(`^(?:https://github\\.com/)?${REPO2}(?:\\.git)?$`, "i").test(value("source") ?? "")) return void 0;
  const ref = value("ref");
  if (!ref) return {};
  return /^v\d+\.\d+\.\d+/.test(ref) ? { tag: ref } : void 0;
}
async function released(version2) {
  const base = (process.env.TELEPATHY_RAW_URL || `https://raw.githubusercontent.com/${REPO2}`).replace(/\/$/, "");
  try {
    const res = await fetch(`${base}/${tagOf(version2)}/package.json`, { signal: AbortSignal.timeout(8e3) });
    return res.ok && (await res.json()).version === version2;
  } catch {
    return false;
  }
}
async function daemonThreads() {
  if (codexBlocked()) return /* @__PURE__ */ new Set();
  try {
    return await withCodexDaemon("codex", process.env, 5e3, async (rpc) => {
      const result = await rpc.request("thread/loaded/list", {});
      return new Set(Array.isArray(result?.data) ? result.data.filter((id) => typeof id === "string") : []);
    });
  } catch {
    return /* @__PURE__ */ new Set();
  }
}
function lastUsed(peer) {
  const log = findRollout(peer.codexHome ?? codexHome(), peer.sessionId);
  return Math.max(lastActivity(peer.id), log ? fs13.statSync(log, { throwIfNoEntry: false })?.mtimeMs ?? 0 : 0);
}
async function sessionsInTheWay(now) {
  const open = listPeers().filter((peer) => peer.agent === "codex" && peer.sessionId && !fs13.existsSync(path15.join(peerDir(peer.id), "hosted.json")) && now - lastUsed(peer) < DAY_MS);
  if (!open.length) return open;
  const reachable = await daemonThreads();
  return open.filter((peer) => !reachable.has(peer.sessionId));
}
async function codexUpdateWaits(install, target, { force = false, now = Date.now() } = {}) {
  if (install.marketplace === "telepathy" && releaseSource("telepathy")?.tag && !await released(target)) {
    return `stays on ${install.version} for now: ${target} is not on GitHub's release page yet.`;
  }
  const sessions = force ? [] : await sessionsInTheWay(now);
  if (!sessions.length) {
    fs13.rmSync(waitFile(), { force: true });
    return void 0;
  }
  const since = Date.parse(readJson(waitFile())?.since ?? "");
  if (now - since > MAX_WAIT_MS) {
    fs13.rmSync(waitFile(), { force: true });
    return void 0;
  }
  if (Number.isNaN(since)) writeJsonAtomic(waitFile(), { since: new Date(now).toISOString() });
  const names = sessions.slice(0, 3).map((peer) => peer.address).join(", ") + (sessions.length > 3 ? ` and ${sessions.length - 3} more` : "");
  return `stays on ${install.version} for now: updating it to ${target} would delay messages to ${names}, open in the ChatGPT app or another Codex window. It updates by itself later. To do it now, quit that app and run \`telepathy update\` again, or run \`telepathy update --force\` and restart the app afterwards.`;
}
async function setTag(marketplace, tag, before, run) {
  const add = (ref) => run({ cmd: "codex", args: ["plugin", "marketplace", "add", REPO2, ...ref ? ["--ref", ref] : []] });
  const removed = await run({ cmd: "codex", args: ["plugin", "marketplace", "remove", marketplace] });
  if (!removed.ok) return removed;
  const added = await add(tag);
  if (added.ok) return added;
  const back = await add(before.tag);
  return back.ok ? added : { ...added, output: `${added.output}
could not put telepathy's marketplace back; run \`codex plugin marketplace add ${REPO2}\`` };
}
async function keepCodexVersion(install, run) {
  const marketplace = install.marketplace;
  const source = marketplace === "telepathy" ? releaseSource(marketplace) : void 0;
  const tag = tagOf(install.version);
  if (!marketplace || !source || source.tag === tag || !await released(install.version)) return void 0;
  return setTag(marketplace, tag, source, run);
}
async function moveCodexPlugin(install, target, run) {
  const marketplace = install.marketplace ?? "telepathy";
  const source = marketplace === "telepathy" ? releaseSource(marketplace) : void 0;
  if (source && target && await released(target)) {
    const set = await setTag(marketplace, tagOf(target), source, run);
    return set.ok ? run({ cmd: "codex", args: ["plugin", "add", `telepathy@${marketplace}`] }) : set;
  }
  if (source?.tag) return { ok: false, output: `could not find ${target ?? "the newest version"} on GitHub` };
  return run({ cmd: "codex", args: ["plugin", "marketplace", "upgrade", marketplace] });
}
function describeCodexMove(install, target) {
  const marketplace = install.marketplace ?? "telepathy";
  if (!target || marketplace !== "telepathy" || !releaseSource(marketplace)) return [`codex plugin marketplace upgrade ${marketplace}`];
  return [`codex plugin marketplace remove ${marketplace}`, `codex plugin marketplace add ${REPO2} --ref ${tagOf(target)}`, `codex plugin add telepathy@${marketplace}`];
}

// src/core/kimi-plugin.ts
import { execFileSync as execFileSync7 } from "node:child_process";
import fs14 from "node:fs";
import path16 from "node:path";
var ID = "telepathy";
var DEFAULT_SOURCE = "https://github.com/Winterrks/telepathy";
var githubWeb = () => (process.env.TELEPATHY_GITHUB_WEB || "https://github.com").replace(/\/$/, "");
var codeload = () => (process.env.TELEPATHY_GITHUB_CODELOAD || "https://codeload.github.com").replace(/\/$/, "");
function parseSource(source) {
  let url;
  try {
    url = new URL(source.trim());
  } catch {
    return void 0;
  }
  if (url.protocol !== "https:" || url.hostname !== "github.com") return void 0;
  const [owner, repoRaw, tree, ...rest] = url.pathname.split("/").filter(Boolean);
  const repo = repoRaw?.replace(/\.git$/, "");
  if (!owner || !repo) return void 0;
  if (tree !== "tree" || !rest.length) return { owner, repo };
  const value = rest.join("/");
  return { owner, repo, ref: { kind: /^[0-9a-f]{40}$/i.test(value) ? "sha" : "branch", value } };
}
async function resolveRef(owner, repo, pinned) {
  if (pinned) return pinned;
  const res = await fetch(`${githubWeb()}/${owner}/${repo}/releases/latest`, { redirect: "manual", signal: AbortSignal.timeout(1e4) });
  if (res.status === 404) return { kind: "branch", value: "HEAD" };
  const tag = /\/releases\/tag\/([^/?#]+)/.exec(res.headers.get("location") ?? "")?.[1];
  if ((res.status === 301 || res.status === 302) && tag) return { kind: "tag", value: decodeURIComponent(tag) };
  throw new Error(`could not look up the latest release of ${owner}/${repo}: HTTP ${res.status}`);
}
async function resolveSha(owner, repo, ref) {
  if (ref.kind === "sha") return ref.value.toLowerCase();
  const res = await fetch(`${githubWeb()}/${owner}/${repo}/commits/${ref.value.split("/").map(encodeURIComponent).join("/")}.atom`, {
    headers: { accept: "application/atom+xml", range: "bytes=0-4095" },
    signal: AbortSignal.timeout(1e4)
  });
  if (!res.ok) throw new Error(`could not resolve ${owner}/${repo}@${ref.value}: HTTP ${res.status}`);
  const sha = /Grit::Commit\/([0-9a-f]{40})/i.exec(await res.text())?.[1];
  if (!sha) throw new Error(`could not resolve ${owner}/${repo}@${ref.value} to a commit`);
  return sha.toLowerCase();
}
function readManifestVersion(root) {
  try {
    const version2 = JSON.parse(fs14.readFileSync(path16.join(root, ".kimi-plugin", "plugin.json"), "utf8")).version;
    return typeof version2 === "string" ? version2 : void 0;
  } catch {
    return void 0;
  }
}
function writeInstalled(plugins) {
  const dir = path16.join(kimiHome(), "plugins");
  fs14.mkdirSync(dir, { recursive: true });
  const final = path16.join(dir, "installed.json");
  fs14.writeFileSync(`${final}.tmp`, JSON.stringify({ version: 1, plugins }, null, 2), "utf8");
  fs14.renameSync(`${final}.tmp`, final);
}
async function installKimiPlugin(options = {}) {
  const home2 = kimiHome();
  if (outsideIsolatedHome(home2)) return { ok: false, output: `left unchanged: ${home2} is outside this TELEPATHY_HOME` };
  const installed = readKimiInstalled() ?? { version: 1, plugins: [] };
  const existing = installed.plugins.find((plugin) => plugin?.id === ID);
  if (existing && existing.source !== "github") {
    if (options.target) return { ok: false, output: "Kimi uses a local copy. Update that folder manually." };
    return { ok: true, output: `Kimi Code loads telepathy from ${existing.root} (${existing.source ?? "a local folder"}); update that copy yourself` };
  }
  const originalSource = existing?.originalSource || DEFAULT_SOURCE;
  const parsed = parseSource(originalSource) ?? parseSource(DEFAULT_SOURCE);
  const owner = existing?.github?.owner ?? parsed.owner;
  const repo = existing?.github?.repo ?? parsed.repo;
  try {
    const ref = await resolveRef(owner, repo, parsed.ref);
    const sha = await resolveSha(owner, repo, ref);
    const managed2 = path16.join(home2, "plugins", "managed", ID);
    const current = existing ? readManifestVersion(existing.root) : void 0;
    if (existing && existing.github?.installedSha === sha && current) {
      if (options.target && isNewer(options.target, current)) throw new Error("Kimi release is still at " + current);
      return { ok: true, output: `already at ${ref.value} (${sha.slice(0, 12)})`, version: current, changed: false };
    }
    if (options.dryRun) return { ok: true, output: `would download ${owner}/${repo}@${ref.value} (${sha.slice(0, 12)}) into ${managed2}` };
    const parent = path16.dirname(managed2);
    fs14.mkdirSync(parent, { recursive: true });
    const staging = fs14.mkdtempSync(path16.join(parent, `${ID}-`));
    const previous = `${staging}-previous`;
    const archive = `${staging}.tar.gz`;
    let moved = false;
    let published = false;
    try {
      const res = await fetch(`${codeload()}/${owner}/${repo}/tar.gz/${sha}`, { signal: AbortSignal.timeout(12e4) });
      if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
      fs14.writeFileSync(archive, Buffer.from(await res.arrayBuffer()));
      execFileSync7("tar", ["-xzf", archive, "-C", staging, "--strip-components=1"], { stdio: "ignore" });
      const version2 = readManifestVersion(staging);
      if (!version2) throw new Error("the download has no .kimi-plugin/plugin.json");
      if (options.target && isNewer(options.target, version2)) throw new Error("Kimi release is still at " + version2);
      if (current && isNewer(current, version2)) throw new Error("refusing to downgrade the Kimi plugin");
      if (existing && fs14.existsSync(path16.join(existing.root, "plugin/dist/server.mjs")) && !fs14.existsSync(path16.join(staging, "plugin/dist/server.mjs"))) throw new Error("incomplete Kimi plugin");
      try {
        fs14.renameSync(managed2, previous);
        moved = true;
      } catch (err) {
        if (err.code !== "ENOENT") throw err;
      }
      fs14.renameSync(staging, managed2);
      published = true;
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const entry = {
        id: ID,
        root: fs14.realpathSync(managed2),
        source: "github",
        enabled: existing?.enabled ?? true,
        installedAt: existing?.installedAt ?? now,
        updatedAt: now,
        originalSource,
        capabilities: existing?.capabilities,
        github: { owner, repo, ref, installedSha: sha }
      };
      const plugins = existing ? installed.plugins.map((plugin) => plugin?.id === ID ? entry : plugin) : [...installed.plugins, entry];
      writeInstalled(plugins);
      if (moved) fs14.rmSync(previous, { recursive: true, force: true });
      const from = current && current !== version2 ? `${current} \u2192 ` : "";
      return { ok: true, output: `${existing ? "updated" : "installed"} ${from}${version2} (${ref.value}, ${sha.slice(0, 12)})`, version: version2, changed: true };
    } catch (err) {
      fs14.rmSync(published ? managed2 : staging, { recursive: true, force: true });
      if (moved) fs14.renameSync(previous, managed2);
      throw err;
    } finally {
      fs14.rmSync(archive, { force: true });
      fs14.rmSync(staging, { recursive: true, force: true });
    }
  } catch (err) {
    return { ok: false, output: err.message };
  }
}

// src/core/update-guard.ts
import fs15 from "node:fs";
import path17 from "node:path";
import { randomUUID } from "node:crypto";
function lockUpdates() {
  const file = path17.join(ensureDir(stateDir()), "auto-update.lock");
  const lock = { pid: process.pid, start: procStart(process.pid), at: (/* @__PURE__ */ new Date()).toISOString(), token: randomUUID() };
  const temp = file + "." + lock.token;
  fs15.writeFileSync(temp, JSON.stringify(lock), { flag: "wx", mode: 384 });
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        fs15.linkSync(temp, file);
        return () => {
          if (readJson(file)?.token === lock.token) fs15.rmSync(file, { force: true });
        };
      } catch (e) {
        if (e.code !== "EEXIST") throw e;
        const old = readJson(file);
        if (old && isSameProcess(old.pid, old.start)) return;
        const stat = fs15.statSync(file, { throwIfNoEntry: false });
        if (!stat) continue;
        if (!old && Date.now() - stat.mtimeMs < 6e4) return;
        if (stat.ino === fs15.statSync(file, { throwIfNoEntry: false })?.ino) fs15.rmSync(file, { force: true });
      }
    }
  } finally {
    fs15.rmSync(temp, { force: true });
  }
}
var entries = (dir) => fs15.readdirSync(dir).filter((name) => !name.startsWith("."));
var fields = ["pid", "procStart", "peerId", "address", "sessionId", "harnessSessionId", "slug"];
function sessionCheck() {
  const root = stateDir();
  const deviceFile = path17.join(root, "bridge", "device.json");
  const deviceId = readJson(deviceFile)?.id;
  const webFile = path17.join(root, "web", "server.json");
  const web = () => readJson(webFile);
  const dashboard = web();
  const active = dashboard && isSameProcess(dashboard.pid, dashboard.procStart);
  const hosts = /* @__PURE__ */ new Map();
  withProcessSnapshot(() => {
    for (const kind of ["agents", "acp-runs", "headless"]) {
      const dir = path17.join(root, kind);
      if (!fs15.existsSync(dir)) continue;
      for (const name of entries(dir)) {
        if (kind === "headless" && !name.endsWith(".json")) continue;
        const file = kind === "headless" ? path17.join(dir, name) : path17.join(dir, name, "state.json");
        const host = readJson(file);
        if (host && (!host.status || host.status === "ready") && isSameProcess(host.pid, host.procStart)) hosts.set(file, host);
      }
    }
  });
  return () => {
    const problems = [];
    if (active && !fs15.existsSync(path17.join(root, "web", "paused.json"))) {
      const current = web();
      if (!current || current.port !== dashboard.port || current.key !== dashboard.key || !isSameProcess(current.pid, current.procStart)) {
        problems.push("dashboard link changed or server exited");
      }
    }
    if (deviceId && readJson(deviceFile)?.id !== deviceId) problems.push("device identity changed");
    withProcessSnapshot(() => {
      for (const [file, before] of hosts) {
        const after = readJson(file);
        if (!after || !isSameProcess(before.pid, before.procStart) || fields.some((name) => before[name] !== void 0 && before[name] !== after[name]) || before.status === "ready" && after.status !== "ready") {
          problems.push(path17.relative(root, file) + " stopped or changed identity during the update");
        }
      }
    });
    return { problems, count: new Set([...hosts.values()].map((h) => h.peerId ?? h.pid)).size };
  };
}

// src/version-check.ts
import path18 from "node:path";
var DEFAULT_URL = "https://raw.githubusercontent.com/Winterrks/telepathy/main/package.json";
var cacheFile = () => path18.join(stateDir(), "github-version.json");
function cachedGithubVersion() {
  return readJson(cacheFile())?.version;
}
async function latestGithubVersion() {
  const override = process.env.TELEPATHY_LATEST_VERSION?.trim();
  if (override) return override;
  const url = process.env.TELEPATHY_VERSION_URL?.trim() || DEFAULT_URL;
  const res = await fetch(url, {
    signal: AbortSignal.timeout(8e3),
    headers: { accept: "application/json", "user-agent": "telepathy-cli" }
  });
  if (!res.ok) throw new Error(`${url} returned ${res.status}`);
  const body = await res.json();
  if (typeof body.version !== "string" || !body.version.trim()) throw new Error("GitHub package.json has no version");
  return body.version.trim();
}

// src/update-all.ts
var REPO3 = "https://github.com/Winterrks/telepathy";
var OPENCODE_SPEC2 = `telepathy@git+${REPO3}.git`;
var STEP_TIMEOUT_MS = 18e4;
function stepsFor(install) {
  const marketplace = install.marketplace ?? "telepathy";
  switch (install.agent) {
    case "claude":
      return [
        { cmd: "claude", args: ["plugin", "marketplace", "update", marketplace] },
        { cmd: "claude", args: ["plugin", "update", `telepathy@${marketplace}`] }
      ];
    case "codex":
      return "codex";
    case "qwen":
      return [{ cmd: "qwen", args: ["extensions", "update", "telepathy"] }];
    case "copilot":
      return [{ cmd: "copilot", args: ["plugin", "update", `telepathy@${marketplace}`] }];
    case "grok":
      return [{ cmd: "grok", args: ["plugin", "update", "telepathy"] }];
    case "cursor":
      return [{ cmd: "cursor-agent", args: ["plugin", "marketplace", "update", marketplace] }];
    case "devin":
      return [{ cmd: "devin", args: ["plugins", "update", "telepathy"] }];
    case "antigravity":
      return [{ cmd: "agy", args: ["plugin", "install", `${REPO3}/tree/main/antigravity`] }];
    case "opencode":
      return isOpencodeNpmInstall(install) ? "opencode-npm" : "cache";
    case "kimi":
      return "kimi";
    case "codebuddy":
      return [
        { cmd: "codebuddy", args: ["plugin", "marketplace", "update", marketplace] },
        { cmd: "codebuddy", args: ["plugin", "update", `telepathy@${marketplace}`], failed: buddyFailed }
      ];
    case "workbuddy": {
      const app = workbuddyAppOf(install.dir);
      if (!app) throw new Error("the WorkBuddy app was not found in Applications");
      return [
        workbuddyStep(app, ["plugin", "marketplace", "update", marketplace]),
        { ...workbuddyStep(app, ["plugin", "update", `telepathy@${marketplace}`]), failed: buddyFailed }
      ];
    }
    default:
      return "cache";
  }
}
async function runHarnessCommand({ cmd, args, env: extra, failed }, cwd = os9.homedir(), env = process.env) {
  const blocked = sandboxSpawnBlock(cmd);
  if (blocked) return { ok: false, output: blocked };
  if (cmd === "codex" && inTestSandbox()) {
    const home2 = configuredEnv("CODEX_HOME");
    if (!home2 || outsideIsolatedHome(home2)) {
      return { ok: false, output: `refusing to run codex outside the test sandbox (${home2 ?? "CODEX_HOME unset"})` };
    }
  }
  const held = await gatekeeperHold(cmd);
  if (held) return { ok: false, output: heldNote(cmd, held), held: true };
  return new Promise((resolve) => {
    let output = "";
    const child = spawn5(cmd, args, { cwd, env: { ...env, ...extra }, stdio: ["pipe", "pipe", "pipe"] });
    const timer = setTimeout(() => child.kill("SIGKILL"), STEP_TIMEOUT_MS);
    child.stdout.on("data", (d) => output += d);
    child.stderr.on("data", (d) => output += d);
    child.stdin.on("error", () => {
    });
    child.stdin.write("y\n".repeat(20));
    child.stdin.end();
    child.on("error", (err) => {
      clearTimeout(timer);
      const missing = err.code === "ENOENT";
      resolve({ ok: false, output: missing ? `\`${cmd}\` is not on PATH` : err.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0 && !failed?.(output), output: code === null ? `timed out after ${STEP_TIMEOUT_MS / 1e3}s` : output });
    });
  });
}
async function refreshPackageCache(install, target) {
  const cache3 = process.env.XDG_CACHE_HOME || path19.join(os9.homedir(), ".cache");
  const npm = isOpencodeNpmInstall(install);
  const base = path19.join(cache3, install.agent);
  const relative = path19.relative(base, install.dir).split(path19.sep);
  if (outsideIsolatedHome(base) || relative.includes("..") || !["npm", "packages"].includes(relative[0])) {
    throw new Error("plugin cache outside the active profile");
  }
  const verify = verifyReplacement(install, target);
  const stage = fs16.mkdtempSync(path19.join(base, ".telepathy-update-"));
  const env = { ...process.env, TELEPATHY_DISABLED: "1", TELEPATHY_AUTO_UPDATE: "0", XDG_CACHE_HOME: stage };
  try {
    if (npm) {
      Object.assign(env, {
        HOME: stage,
        XDG_CONFIG_HOME: path19.join(stage, "config"),
        XDG_DATA_HOME: path19.join(stage, "data"),
        XDG_STATE_HOME: path19.join(stage, "state"),
        OPENCODE_DISABLE_AUTOUPDATE: "true",
        NPM_CONFIG_IGNORE_SCRIPTS: "true"
      });
      for (const key of ["OPENCODE_CONFIG", "OPENCODE_CONFIG_CONTENT", "OPENCODE_CONFIG_DIR", "OPENCODE_DB"]) delete env[key];
    }
    const result = await runHarnessCommand(npm ? { cmd: "opencode", args: ["plugin", "add", OPENCODE_SPEC2] } : { cmd: install.agent, args: ["debug", "config"] }, npm ? stage : os9.homedir(), env);
    if (!result.ok && result.held) return result;
    const staged = path19.join(stage, install.agent);
    const parent = path19.join(staged, relative[0], relative[1]);
    const timestamp = npm && fs16.existsSync(parent) ? fs16.readdirSync(parent).filter((n) => /^\d+$/.test(n)).sort().at(-1) : void 0;
    if (npm && timestamp) relative[2] = timestamp;
    const next = path19.join(staged, ...relative);
    const pkg = readJson(path19.join(next, "package.json"));
    if (!result.ok || !pkg?.version || pkg.name !== "telepathy" || npm && !timestamp) {
      return { ok: false, output: "it didn't reinstall telepathy, so the old copy was kept." };
    }
    verify({ ...install, version: pkg.version, dir: next });
    if (npm) {
      const currentDir = path19.dirname(path19.dirname(install.dir));
      const newDir = path19.join(path19.dirname(currentDir), timestamp);
      if (fs16.existsSync(newDir) || Number(timestamp) <= Number(path19.basename(currentDir))) throw new Error("invalid OpenCode install time");
      fs16.renameSync(path19.join(parent, timestamp), newDir);
    } else {
      swapFolder(next, install.dir, () => {
        verify(installedCopy(install));
        if (install.agent === "kilo" && fs16.existsSync(next + ".json")) fs16.renameSync(next + ".json", install.dir + ".json");
      });
    }
    return { ok: true, output: "installed " + pkg.version };
  } finally {
    fs16.rmSync(stage, { recursive: true, force: true });
  }
}
async function updateInstall(install, target, force = false) {
  try {
    const steps = stepsFor(install);
    if (steps === "cache" || steps === "opencode-npm") return await refreshPackageCache(install, target);
    if (steps === "kimi") return await installKimiPlugin({ target });
    if (steps === "codex") {
      const waits = await codexUpdateWaits(install, target ?? "the newest version", { force });
      if (waits) {
        await keepCodexVersion(install, runHarnessCommand);
        return { ok: true, output: waits, waits };
      }
      return await protectPlugin(install, target, () => moveCodexPlugin(install, target, runHarnessCommand));
    }
    return await protectPlugin(install, target, async () => {
      let result = { ok: true, output: "" };
      for (const step of steps) if (!(result = await runHarnessCommand(step)).ok) break;
      return result;
    });
  } catch (e) {
    return { ok: false, output: errorText(e) };
  }
}
function describeUpdate(install, target) {
  const steps = stepsFor(install);
  if (steps === "cache") return `stage a fresh package cache and run \`${install.agent} debug config\` to reinstall`;
  if (steps === "opencode-npm") return `stage a new version alongside existing copies with \`opencode plugin add ${OPENCODE_SPEC2}\` to reinstall`;
  if (steps === "codex") return describeCodexMove(install, target).map((s) => `\`${s}\``).join(", then ");
  if (steps === "kimi") return "download the latest release into ~/.kimi-code/plugins/managed/telepathy, as `/plugins install` does";
  return steps.map((s) => `\`${[s.cmd, ...s.args].join(" ")}\``).join(", then ");
}
async function replaceRetiredAdapter(harness, dryRun = false) {
  const acp = harness.acp;
  const old = acp ? retiredAdapter(acp) : void 0;
  if (!acp?.installHint || !old) return void 0;
  const [cmd, ...rest] = acp.installHint.split(" ");
  if (dryRun) return { ok: true, text: `would replace ${old} with \`${acp.installHint}\`` };
  const removed = await runHarnessCommand({ cmd: "npm", args: ["uninstall", "-g", old] });
  const added = removed.ok ? await runHarnessCommand({ cmd, args: rest }) : removed;
  if (added.ok) return { ok: true, text: `replaced ${old}, which is no longer updated, with ${rest.at(-1)}` };
  const tail = added.output.split("\n").map((line) => line.trim()).filter(Boolean).at(-1) ?? "failed";
  return { ok: false, text: `could not replace ${old} (${tail}); run \`npm uninstall -g ${old} && ${acp.installHint}\`` };
}
async function retrustChangedCodexHooks(say) {
  const result = await trustTelepathyCodexHooks(["modified"]);
  if (result.trusted.length) {
    say(
      result.via === "daemon" ? `Codex: approved telepathy's ${result.trusted.length} updated hooks again; open Codex sessions picked that up.` : `Codex: approved telepathy's ${result.trusted.length} updated hooks again. Codex sessions started from now on use them.`
    );
  }
  const untrusted = result.left.filter((hook) => hook.trustStatus === "untrusted").length;
  if (untrusted) say(`Codex: ${untrusted} telepathy hooks were never approved. Open /hooks in Codex, or run \`telepathy setup\`.`);
  if (result.error) {
    say(`Codex: could not check telepathy's hooks (${result.error}). If /hooks shows them changed, approve them there.`);
    return false;
  }
  return true;
}
var lastLine = (text) => text.split("\n").map((l) => l.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").trim()).filter(Boolean).at(-1) ?? "";
async function latestKnown() {
  if (process.env.TELEPATHY_LATEST_VERSION?.trim()) return process.env.TELEPATHY_LATEST_VERSION.trim();
  try {
    return await latestGithubVersion();
  } catch {
    return cachedGithubVersion();
  }
}
var alreadyCurrent = (install, latest) => !!latest && !isNewer(latest, install.version);
async function updateAll(options = {}) {
  if (options.dryRun) return updateWhileLocked(options, await latestKnown());
  const release = lockUpdates();
  if (!release) {
    (options.log ?? console.error)("A Telepathy update is already running.");
    return 1;
  }
  try {
    return await updateWhileLocked(options, await latestKnown());
  } finally {
    release();
  }
}
async function updateWhileLocked(options, latest, automatic = false) {
  const dryRun = options.dryRun === true;
  const say = options.log ?? ((line) => console.log(line));
  const check = dryRun ? void 0 : sessionCheck();
  let failed = false;
  try {
    failed = !await updatePlugins(options, latest, automatic);
  } catch (e) {
    say("Plugin update failed: " + errorText(e));
    failed = true;
  }
  try {
    const cli = await updateGlobalCli({ dryRun });
    if (cli) {
      say(cli.line);
      if (!cli.ok) failed = true;
    } else if (!automatic) say("No global npm installation of telepathy-cli found in this profile.");
  } catch (e) {
    say("CLI update failed: " + errorText(e));
    failed = true;
  }
  for (const harness of harnesses()) {
    const adapter = await updateAdapter(harness, { dryRun });
    if (!adapter) continue;
    if (!automatic || adapter.changed || !adapter.ok) say(adapter.line);
    if (!adapter.ok) failed = true;
  }
  if (check) {
    const { problems, count } = check();
    if (problems.length) {
      for (const problem of problems) say("Check session continuity: " + problem);
      failed = true;
    } else if (count) say(`Verified ${count} running session${count === 1 ? "" : "s"} with unchanged IDs.`);
  }
  return failed ? 1 : 0;
}
async function keepCodex(installs, say) {
  for (const install of installs) {
    if (install.agent !== "codex") continue;
    const kept = await keepCodexVersion(install, runHarnessCommand);
    if (kept && !kept.ok) say(`Codex: could not keep it at ${install.version}, so Codex may update it by itself (${lastLine(kept.output)})`);
  }
}
async function updatePlugins(options, latest, automatic) {
  const { dryRun, log } = options;
  const say = log ?? ((line) => console.log(line));
  const before = installsInScope();
  if (automatic && !latest) return false;
  if (automatic && before.every((install) => alreadyCurrent(install, latest))) {
    say(`current ${latest}; ${before.length} install(s)`);
    await keepCodex(before, say);
    return !before.some((i) => i.agent === "codex") || retrustChangedCodexHooks(say);
  }
  if (!before.length) {
    say("No agent on this machine has telepathy installed.");
    return true;
  }
  say(`telepathy is installed in: ${before.map((i) => `${agentLabel(i.agent)} ${i.version}`).join(", ")}.`);
  if (dryRun) {
    for (const install of before) {
      if (alreadyCurrent(install, latest)) {
        say(`- ${agentLabel(install.agent)}: already current`);
        continue;
      }
      say(`- ${agentLabel(install.agent)}: ${describeUpdate(install, latest)}`);
    }
    return true;
  }
  const failures = [];
  const held = [];
  for (const install of before) {
    if (alreadyCurrent(install, latest)) {
      say(`Updating ${agentLabel(install.agent)}\u2026 already current`);
      await keepCodex([install], say);
      continue;
    }
    if (log) log(`Updating ${agentLabel(install.agent)}\u2026`);
    else process.stdout.write(`Updating ${agentLabel(install.agent)}\u2026 `);
    const result = await updateInstall(install, latest, options.force);
    if (result.waits) say(result.waits);
    else if (result.ok) say("done");
    else {
      say(`failed: ${lastLine(result.output)}`);
      (result.held ? held : failures).push(agentLabel(install.agent));
    }
  }
  const after = installsInScope();
  let changed = false;
  say("\nInstalled versions:");
  for (const install of before) {
    const now = installedCopy(install, after)?.version ?? "not found";
    if (install.version !== now) changed = true;
    say(`- ${agentLabel(install.agent)}: ${install.version === now ? now : `${install.version} \u2192 ${now}`}`);
  }
  if (changed) {
    say(
      "\nSessions that are already running keep the version they started with: restart them to load the update."
    );
  }
  if (after.some((i) => i.agent === "codex") && !held.includes(agentLabel("codex")) && !failures.includes(agentLabel("codex")) && !await retrustChangedCodexHooks(say)) failures.push("Codex hook check");
  for (const harness of harnesses()) {
    const replaced = await replaceRetiredAdapter(harness);
    if (replaced) {
      say(`${agentLabel(harness.agent)}: ${replaced.text}.`);
      if (!replaced.ok) failures.push(agentLabel(harness.agent) + " adapter");
    }
  }
  if (failures.length || held.length) {
    if (failures.length) say(`
Not updated: ${failures.join(", ")}. Run their own update command to see why.`);
    if (held.length) say(`
Not updated: ${held.join(", ")}, until macOS approves ${held.length === 1 ? "its program" : "their programs"} on this Mac (see above).`);
    return false;
  }
  return true;
}
function invokedAsUpdateAll() {
  const entry = process.argv[1] ?? "";
  return /(?:^|[/\\])update-all\.(?:mjs|ts|js)$/.test(entry);
}
if (invokedAsUpdateAll()) {
  const code = await updateAll({ dryRun: process.argv.includes("--dry-run"), force: process.argv.includes("--force") });
  if (code !== 0) process.exitCode = code;
}
export {
  describeUpdate,
  keepCodex,
  latestKnown,
  replaceRetiredAdapter,
  retrustChangedCodexHooks,
  runHarnessCommand,
  updateAll,
  updateInstall,
  updateWhileLocked
};
