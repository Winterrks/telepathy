import { createRequire as __umCreateRequire } from 'node:module'; const require = __umCreateRequire(import.meta.url);

// src/update-all.ts
import { spawn as spawn5 } from "node:child_process";
import fs11 from "node:fs";
import os7 from "node:os";
import path13 from "node:path";

// src/cli-self-update.ts
import { execFileSync as execFileSync3, spawn } from "node:child_process";
import fs7 from "node:fs";
import path8 from "node:path";

// src/cli/harnesses.ts
import { execFileSync } from "node:child_process";
import fs3 from "node:fs";
import path3 from "node:path";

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

// src/core/workbuddy-cli.ts
import fs2 from "node:fs";
import os2 from "node:os";
import path2 from "node:path";

// src/core/sandbox-launch.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
function inTestSandbox() {
  return process.env.TELEPATHY_SANDBOX === "1";
}
function realpathOr(file) {
  try {
    return fs.realpathSync(file);
  } catch {
    return path.resolve(file);
  }
}
function resolveOnPath(cmd, env = process.env) {
  if (cmd.includes("/") || cmd.includes("\\")) {
    const abs = path.resolve(cmd);
    return fs.existsSync(abs) ? abs : void 0;
  }
  for (const dir of (env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, cmd);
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
  return resolved === tmp || resolved.startsWith(tmp + path.sep);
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
var appRoots = () => inTestSandbox() ? [process.env.TELEPATHY_WORKBUDDY_APPS ?? ""].filter(Boolean) : ["/Applications", path2.join(os2.homedir(), "Applications")];
function workbuddyApps(roots = appRoots()) {
  return APPS.flatMap(({ name, dir }) => {
    const cli = roots.map((root) => path2.join(root, name, "Contents", "Resources", "app.asar.unpacked", "cli", "bin", "codebuddy")).find((file) => fs2.existsSync(file));
    return cli ? [{ cli, configDir: path2.join(os2.homedir(), dir) }] : [];
  });
}
var workbuddyStep = (app, args) => ({
  cmd: app.cli,
  args,
  env: { CODEBUDDY_FORCE_LITE_WB_BUNDLE: "1", CODEBUDDY_CONFIG_DIR: app.configDir }
});
var workbuddyAppOf = (pluginDir, apps = workbuddyApps()) => apps.find((app) => path2.resolve(pluginDir).startsWith(app.configDir + path2.sep));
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
  return found && found.split(path3.sep).join("/").includes(`/node_modules/${acp.replaces}/`) ? acp.replaces : void 0;
}

// src/cli/launch.ts
import path6 from "node:path";

// src/core/installs.ts
import fs5 from "node:fs";
import os4 from "node:os";
import path5 from "node:path";

// src/core/paths.ts
import fs4 from "node:fs";
import os3 from "node:os";
import path4 from "node:path";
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
  return configuredEnv("TELEPATHY_HOME") || path4.join(os3.homedir(), ".telepathy");
}
function ensureDir(dir) {
  fs4.mkdirSync(dir, { recursive: true, mode: 448 });
  return dir;
}
function writeJsonAtomic(file, value) {
  ensureDir(path4.dirname(file));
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
var cacheHome = () => process.env.XDG_CACHE_HOME || path5.join(home(), ".cache");
var dataHome = () => process.env.XDG_DATA_HOME || path5.join(home(), ".local", "share");
function resolveReal(dir) {
  const abs = path5.resolve(dir);
  const missing = [];
  let current = abs;
  while (current !== path5.dirname(current)) {
    try {
      return path5.join(fs5.realpathSync(current), ...missing);
    } catch {
      missing.unshift(path5.basename(current));
      current = path5.dirname(current);
    }
  }
  return abs;
}
function genericDir(dir) {
  const normalized = resolveReal(dir);
  if (normalized === path5.parse(normalized).root) return true;
  const generic = ["/tmp", "/var", "/private", "/private/tmp", "/var/tmp", "/private/var"];
  if (generic.includes(normalized)) return true;
  try {
    const tmp = resolveReal(os4.tmpdir());
    if (normalized === tmp || normalized === path5.dirname(tmp)) return true;
  } catch {
  }
  return false;
}
function isolatedStateRoots() {
  const explicit = configuredEnv("TELEPATHY_HOME");
  if (!explicit) return void 0;
  const state = resolveReal(explicit);
  let passwd = path5.resolve(os4.userInfo().homedir);
  try {
    passwd = fs5.realpathSync(passwd);
  } catch {
  }
  if (state === resolveReal(path5.join(passwd, ".telepathy"))) return void 0;
  const parent = path5.dirname(state);
  const roots = [genericDir(parent) || parent === passwd ? state : parent];
  let apparent = path5.resolve(os4.homedir());
  try {
    apparent = fs5.realpathSync(apparent);
  } catch {
  }
  const covered = roots.some((root) => apparent === root || apparent.startsWith(root + path5.sep));
  if (apparent !== passwd && !covered) roots.push(apparent);
  return roots;
}
function inRoots(dir, roots) {
  const resolved = resolveReal(dir);
  return roots.some((root) => resolved === root || resolved.startsWith(root + path5.sep));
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
    return /^\s*(?:var )?VERSION = (?:true \? )?"(\d+\.\d+\.\d+[^"]*)"/m.exec(fs5.readFileSync(path5.join(dir, "dist", "server.mjs"), "utf8"))?.[1];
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
  const configDir = process.env.CLAUDE_CONFIG_DIR || path5.join(home(), ".claude");
  let plugins = {};
  try {
    plugins = JSON.parse(fs5.readFileSync(path5.join(configDir, "plugins", "installed_plugins.json"), "utf8")).plugins ?? {};
  } catch {
    return [];
  }
  return Object.entries(plugins).filter(([key]) => key.startsWith("telepathy@")).flatMap(
    ([key, entries2]) => (entries2 ?? []).filter((e) => e.version && e.installPath).map((e) => ({ agent: "claude", version: e.version, dir: e.installPath, marketplace: key.slice("telepathy@".length) }))
  );
}
var workbuddyDirs = () => [".workbuddy-ai", ".workbuddy"].map((dir) => path5.join(home(), dir));
function buddy(agent) {
  const dirs = agent === "workbuddy" ? workbuddyDirs() : [configuredEnv("CODEBUDDY_CONFIG_DIR") || path5.join(home(), ".codebuddy")];
  return dirs.flatMap((dir) => {
    const record2 = readJson(path5.join(dir, "plugins", "installed_plugins.json"));
    return Object.entries(record2?.plugins ?? {}).filter(([key]) => key.startsWith("telepathy@")).flatMap(
      ([key, entries2]) => (Array.isArray(entries2) ? entries2 : []).filter((e) => e.version && e.installPath).map((e) => ({ agent, version: e.version, dir: e.installPath, marketplace: key.slice("telepathy@".length) }))
    );
  });
}
function codex() {
  const cache2 = path5.join(process.env.CODEX_HOME || path5.join(home(), ".codex"), "plugins", "cache");
  return list(cache2).flatMap((marketplace) => {
    const parent = path5.join(cache2, marketplace, "telepathy");
    const newest = newestOf(list(parent).filter((v) => /^\d+\.\d+\.\d+/.test(v)).map((version2) => ({ agent: "codex", version: version2, dir: path5.join(parent, version2), marketplace })));
    return newest ? [newest] : [];
  });
}
function extension(agent) {
  const dir = path5.join(home(), `.${agent}`, "extensions", "telepathy");
  const version2 = readVersion(path5.join(dir, `${agent}-extension.json`));
  return version2 ? [{ agent, version: version2, dir }] : [];
}
var COPILOT_MANIFESTS = [".github/plugin/plugin.json", ".plugin/plugin.json", "plugin.json", ".claude-plugin/plugin.json"];
function manifestAt(dir) {
  for (const rel of COPILOT_MANIFESTS) {
    const body = readJson(path5.join(dir, rel));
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
  const named = manifest?.name === "telepathy" || path5.basename(dir) === "telepathy" || !manifest && version2 !== void 0;
  if (!named) return void 0;
  return { agent: "copilot", version: found, dir, ...marketplace ? { marketplace } : {} };
}
function copilotTree(root) {
  return list(root).flatMap((marketplace) => {
    const marketName = marketplace === "_direct" ? void 0 : marketplace;
    return list(path5.join(root, marketplace)).flatMap((child) => {
      const install = asCopilotInstall(path5.join(root, marketplace, child), marketName);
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
    dirs.push(path5.resolve(base, body.path));
  }
  return dirs;
}
function pluginsInFolder(dir, marketplace) {
  const own = asCopilotInstall(dir, marketplace);
  const children = list(dir).flatMap((child) => {
    const install = asCopilotInstall(path5.join(dir, child), marketplace);
    return install ? [install] : [];
  });
  return [...own ? [own] : [], ...children];
}
function launchCwd(argv = process.argv) {
  let cwd = process.cwd();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--cwd" && argv[i + 1] && !argv[i + 1].startsWith("--")) cwd = path5.resolve(argv[++i]);
    else if (arg.startsWith("--cwd=")) cwd = path5.resolve(arg.slice("--cwd=".length));
  }
  return cwd;
}
function pluginDirsFromArgv(argv = process.argv) {
  const cwd = launchCwd(argv);
  const dirs = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--plugin-dir" && argv[i + 1] && !argv[i + 1].startsWith("-")) dirs.push(path5.resolve(cwd, argv[++i]));
    else if (arg.startsWith("--plugin-dir=")) dirs.push(path5.resolve(cwd, arg.slice("--plugin-dir=".length)));
  }
  return dirs;
}
function copilotConfigDirs() {
  const dirs = [];
  const add = (dir) => {
    if (!dir) return;
    const resolved = path5.resolve(dir);
    if (!dirs.includes(resolved)) dirs.push(resolved);
  };
  add(configuredEnv("COPILOT_HOME"));
  add(path5.join(home(), ".copilot"));
  add(configuredEnv("TELEPATHY_HOME") ? path5.join(configuredEnv("TELEPATHY_HOME"), ".copilot") : void 0);
  for (const root of isolatedStateRoots() ?? []) add(path5.join(root, ".copilot"));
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
    ...copilotTree(path5.join(dir, "installed-plugins")),
    ...installsFromConfigFile(path5.join(dir, "config.json")),
    ...installsFromConfigFile(path5.join(dir, "settings.json")),
    ...marketplaceDirs(path5.join(dir, "settings.json"), dir).flatMap((folder2) => pluginsInFolder(folder2))
  ]);
  const cwd = launchCwd();
  const projectSettings = [path5.join(cwd, ".github", "copilot", "settings.json"), path5.join(cwd, ".github", "copilot", "settings.local.json")];
  const fromProject = projectSettings.flatMap((file) => [
    ...installsFromConfigFile(file),
    ...marketplaceDirs(file, cwd).flatMap((folder2) => pluginsInFolder(folder2))
  ]);
  const fromArgs = pluginDirsFromArgv().flatMap((dir) => pluginsInFolder(dir));
  return dedupeInstalls([...fromConfigs, ...fromProject, ...fromArgs]);
}
function devin() {
  const cache2 = path5.join(dataHome(), "devin", "cli", "plugins", "cache");
  const found = list(cache2).filter((name) => /telepathy/i.test(name)).flatMap(
    (name) => list(path5.join(cache2, name)).flatMap((version2) => {
      const dir = path5.join(cache2, name, version2);
      const manifest = readVersion(path5.join(dir, ".devin-plugin", "plugin.json"));
      return manifest ? [{ agent: "devin", version: manifest, dir }] : [];
    })
  );
  const newest = newestOf(found);
  return newest ? [newest] : [];
}
function antigravity() {
  const dirs = [
    path5.join(home(), ".gemini", "config", "plugins", "telepathy"),
    path5.join(home(), ".gemini", "antigravity-cli", "plugins", "telepathy")
  ];
  const found = dirs.flatMap((dir) => {
    const version2 = builtVersion(dir);
    return version2 ? [{ agent: "antigravity", version: version2, dir }] : [];
  });
  const newest = newestOf(found);
  return newest ? [newest] : [];
}
var kimiHome = () => process.env.KIMI_CODE_HOME || path5.join(home(), ".kimi-code");
function readKimiInstalled() {
  const file = readJson(path5.join(kimiHome(), "plugins", "installed.json"));
  if (!file || !Array.isArray(file.plugins)) return void 0;
  return { version: file.version ?? 1, plugins: file.plugins };
}
function kimi() {
  const entry = readKimiInstalled()?.plugins.find((plugin) => plugin?.id === "telepathy");
  if (!entry || typeof entry.root !== "string") return [];
  const version2 = readVersion(path5.join(entry.root, ".kimi-plugin", "plugin.json"));
  return version2 ? [{ agent: "kimi", version: version2, dir: entry.root }] : [];
}
function opencodeNpmCache() {
  const npm = path5.join(cacheHome(), "opencode", "npm");
  return list(npm).filter((name) => /telepathy/i.test(name)).flatMap((name) => list(path5.join(npm, name)).map((install) => path5.join(npm, name, install, "node_modules", "telepathy"))).filter((dir) => fs5.existsSync(path5.join(dir, "package.json")));
}
var isOpencodeNpmInstall = (install) => install.agent === "opencode" && install.dir.startsWith(path5.join(cacheHome(), "opencode", "npm") + path5.sep);
function packageCache(agent) {
  const packages = path5.join(cacheHome(), agent, "packages");
  const candidates = agent === "opencode" ? [...opencodeNpmCache(), ...list(packages).filter((name) => name.startsWith("telepathy@")).flatMap((name) => {
    const found2 = [];
    const walk = (dir, depth) => {
      if (fs5.existsSync(path5.join(dir, "node_modules", "telepathy", "package.json"))) found2.push(path5.join(dir, "node_modules", "telepathy"));
      else if (depth < 4) for (const sub of list(dir)) walk(path5.join(dir, sub), depth + 1);
    };
    walk(path5.join(packages, name), 0);
    return found2;
  })] : list(path5.join(packages, "git")).filter((name) => /telepathy/i.test(name) && !name.endsWith(".json")).map((name) => path5.join(packages, "git", name));
  const found = candidates.flatMap((dir) => {
    const version2 = readVersion(path5.join(dir, "package.json"));
    return version2 ? [{ agent, version: version2, dir }] : [];
  });
  const newest = newestOf(found);
  return newest ? [newest] : [];
}
function grok() {
  const root = path5.join(process.env.GROK_HOME || path5.join(home(), ".grok"), "installed-plugins");
  const registry2 = readJson(path5.join(root, "registry.json"));
  return Object.values(registry2?.repos ?? {}).flatMap((repo) => {
    if (!repo.plugins?.telepathy || !repo.path || path5.dirname(repo.path) !== root) return [];
    for (const dir of [repo.path, path5.join(repo.path, "plugin")]) {
      const manifest = readJson(path5.join(dir, ".grok-plugin/plugin.json"));
      if (manifest?.name === "telepathy" && manifest.version) return [{ agent: "grok", dir, version: manifest.version }];
    }
    return [];
  });
}
function cursor() {
  const cache2 = path5.join(home(), ".cursor", "plugins", "cache");
  return list(cache2).flatMap((marketplace) => {
    const parent = path5.join(cache2, marketplace, "telepathy");
    const newest = newestOf(list(parent).flatMap((hash) => {
      const dir = path5.join(parent, hash);
      const manifest = readJson(path5.join(dir, ".cursor-plugin/plugin.json"));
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

// src/core/version.ts
var VERSION = true ? "0.17.2" : "0.0.0-dev";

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

// src/core/peers.ts
var PEER_DIR_RE = new RegExp(`^(${AGENT_ALTERNATION})-([A-Za-z0-9][A-Za-z0-9_-]*)$`);
var AGENT_PREFIX_RE = new RegExp(`^(${AGENT_ALTERNATION}):`);
var REF_RE = new RegExp(`^(${AGENT_ALTERNATION})-(\\d+|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|ses_[A-Za-z0-9]+)$`);
var HOLD_MS = 60 * 6e4;
var SESSION_KEEP_MS = 24 * 60 * 6e4;
var SERVICE_SESSION_ACTIVE_MS = 12 * 60 * 6e4;
function slugify(value) {
  return value.normalize("NFKD").replace(new RegExp("(\\p{Script=Latin})\\p{M}+", "gu"), "$1").normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 40).replace(/[-.]+$/g, "");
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
  const dirs = (env.CLAUDE_CODE_PLUGIN_DIRS ?? "").split(path6.delimiter).filter(Boolean);
  if (!dirs.includes(install.dir)) env.CLAUDE_CODE_PLUGIN_DIRS = [install.dir, ...dirs].join(path6.delimiter);
}

// src/core/plugin-files.ts
import fs6 from "node:fs";
import os5 from "node:os";
import path7 from "node:path";
var errorText = (err) => err instanceof Error ? err.message : String(err);
function installedCopy(previous, installs = installsInScope()) {
  const app = (i) => i.agent === "workbuddy" ? path7.resolve(i.dir).split(path7.join("plugins", "cache"))[0] : "";
  const candidates = installs.filter((i) => i.agent === previous.agent && i.marketplace === previous.marketplace && app(i) === app(previous));
  return candidates.find((i) => path7.resolve(i.dir) === path7.resolve(previous.dir)) ?? (candidates.length === 1 ? candidates[0] : void 0);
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
  const files = runtimeFiles.filter((file) => fs6.existsSync(path7.join(install.dir, file)));
  return (next) => {
    if (!next || !fs6.existsSync(next.dir)) throw new Error("plugin missing after update");
    if (!isNewer(next.version, install.version) || target && isNewer(target, next.version)) {
      throw new Error("found " + next.version + " after update, expected " + (target ?? "a newer version"));
    }
    for (const file of files) {
      const stat = fs6.statSync(path7.join(next.dir, file), { throwIfNoEntry: false });
      if (!stat?.isFile() || !stat.size) throw new Error("incomplete plugin, missing " + file);
    }
    if (install.agent === "codex" && files.length) {
      const manifest = readJson(path7.join(next.dir, ".codex-plugin/plugin.json"));
      if (manifest?.version !== next.version) throw new Error("Codex manifest does not match the installed version");
    }
  };
}
var version = /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/;
var copy = (src, dest) => fs6.cpSync(src, dest, { recursive: true, verbatimSymlinks: true, force: false, errorOnExist: true });
var folder = (dir) => fs6.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() === true;
function swapFolder(src, dest, verify) {
  const parent = ensureDir(path7.dirname(dest));
  const temp = fs6.mkdtempSync(path7.join(parent, ".tp-swap-"));
  const next = path7.join(temp, "next");
  const prior = path7.join(temp, "prior");
  try {
    copy(src, next);
    if (fs6.existsSync(dest)) fs6.renameSync(dest, prior);
    try {
      fs6.renameSync(next, dest);
      verify?.();
    } catch (err) {
      if (!fs6.existsSync(next) && fs6.existsSync(dest)) fs6.renameSync(dest, next);
      if (fs6.existsSync(prior)) fs6.renameSync(prior, dest);
      throw err;
    }
    fs6.rmSync(prior, { recursive: true, force: true });
  } finally {
    if (!fs6.existsSync(prior)) fs6.rmSync(temp, { recursive: true, force: true });
  }
}
function managed(install) {
  const { dir, agent } = install;
  if (!folder(dir) || outsideIsolatedHome(dir)) return;
  if (agent === "qwen" || agent === "antigravity") return "fixed";
  if (agent === "copilot" && path7.basename(dir) === "telepathy" && path7.basename(path7.dirname(path7.dirname(dir))) === "installed-plugins") return "fixed";
  if (agent === "grok") {
    const repo = path7.basename(dir) === "plugin" ? path7.dirname(dir) : dir;
    if (path7.basename(path7.dirname(repo)) === "installed-plugins") return "fixed";
  }
  if (agent === "cursor" && path7.basename(path7.dirname(dir)) === "telepathy") return "versions";
  if (!version.test(path7.basename(dir))) return;
  const parent = path7.dirname(dir);
  if (agent === "devin" && /telepathy/i.test(path7.basename(parent))) return "versions";
  if (agent === "codex" && path7.basename(parent) === "telepathy") return "versions";
  if ((agent === "codebuddy" || agent === "workbuddy") && path7.basename(parent) === "telepathy" && path7.basename(path7.dirname(path7.dirname(parent))) === "cache") return "versions";
  if (agent === "claude") {
    const cache2 = path7.join(process.env.CLAUDE_CONFIG_DIR || path7.join(os5.homedir(), ".claude"), "plugins", "cache");
    if (path7.basename(parent) === "telepathy" && path7.dirname(path7.dirname(parent)) === cache2) return "versions";
  }
}
async function protectPlugin(install, target, change) {
  const mode = managed(install);
  const verify = verifyReplacement(install, target);
  const parent = path7.dirname(install.dir);
  const saved = /* @__PURE__ */ new Map();
  const isRelease = (name) => install.agent === "cursor" ? /^[a-f0-9]{40}$/i.test(name) : version.test(name);
  const root = fs6.mkdtempSync(path7.join(ensureDir(stateDir()), "update-"));
  const registry2 = path7.join(process.env.CLAUDE_CONFIG_DIR || path7.join(os5.homedir(), ".claude"), "plugins/installed_plugins.json");
  const key = "telepathy@" + install.marketplace;
  const entry = mode && install.agent === "claude" ? readJson(registry2)?.plugins?.[key] : void 0;
  let preserve = false;
  try {
    const versions = mode === "versions" ? fs6.readdirSync(parent).filter(isRelease) : [];
    const dirs = mode === "fixed" ? [install.dir] : versions.map((name) => path7.join(parent, name));
    for (const dir of dirs) {
      if (!folder(dir)) continue;
      const to = path7.join(root, String(saved.size));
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
        for (const v of fs6.readdirSync(parent)) {
          if (!isRelease(v) || versions.includes(v)) continue;
          const dir = path7.join(parent, v);
          if (folder(dir)) fs6.rmSync(dir, { recursive: true, force: true });
        }
      }
      for (const [dir, backup] of saved) {
        if (!fs6.existsSync(dir) || !result.ok && !result.held && dir === install.dir) {
          swapFolder(backup, dir);
        } else if (mode === "versions" && folder(dir)) {
          for (const file of runtimeFiles) {
            const source = path7.join(backup, file);
            const dest = path7.join(dir, file);
            if (fs6.existsSync(source) && !fs6.existsSync(dest)) {
              ensureDir(path7.dirname(dest));
              fs6.copyFileSync(source, dest, fs6.constants.COPYFILE_EXCL);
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
    if (!preserve) fs6.rmSync(root, { force: true, recursive: true });
  }
}

// src/cli-self-update.ts
var PACKAGE = "telepathy-cli";
var registry = () => (process.env.TELEPATHY_NPM_REGISTRY || "https://registry.npmjs.org").replace(/\/$/, "");
var manifestOf = (dir) => JSON.parse(fs7.readFileSync(path8.join(dir, "package.json"), "utf8"));
function globalPackageDir(name) {
  if (inTestSandbox()) {
    const npm = resolveOnPath("npm");
    if (!npm || !isolatedStateRoots() || outsideIsolatedHome(npm) || sandboxSpawnBlock("npm")) return void 0;
  }
  let root;
  try {
    root = execFileSync3("npm", ["root", "-g"], { encoding: "utf8", timeout: 15e3, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return void 0;
  }
  const dir = path8.join(root, name);
  try {
    return manifestOf(dir).name === name && !outsideIsolatedHome(dir) && fs7.lstatSync(dir).isDirectory() ? dir : void 0;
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
    stage = fs7.mkdtempSync(path8.join(path8.dirname(dir), `.${path8.basename(name)}-`));
    const result = await runHarnessCommand({
      cmd: "npm",
      args: ["install", "-g", `${name}@${latest}`, "--prefix", stage, "--ignore-scripts", "--no-fund", "--no-audit", "--registry", registry()]
    });
    if (!result.ok) throw new Error(result.output.trim().split("\n").at(-1) || "npm install failed");
    const next = path8.join(stage, process.platform === "win32" ? "" : "lib", "node_modules", name);
    check(next, latest);
    await tryOut(next);
    swapFolder(next, dir, () => check(dir, latest));
    return { ok: true, changed: true, line: `${label}: ${current ?? "unknown"} \u2192 ${latest}` };
  } catch (err) {
    return { ok: false, line: `${label}: update failed (${errorText(err)})` };
  } finally {
    if (stage) fs7.rmSync(stage, { recursive: true, force: true });
  }
}
async function updateGlobalCli(options = {}) {
  const dir = globalCliDir();
  if (!dir) return void 0;
  return updateGlobalPackage(dir, PACKAGE, "telepathy CLI", (d, latest) => {
    const pkg = manifestOf(d);
    if (pkg.name !== PACKAGE || pkg.version !== latest || pkg.bin?.telepathy !== "dist/telepathy.mjs" || Object.keys(pkg.dependencies ?? {}).length) throw new Error("unexpected CLI package layout");
    const entry = path8.join(d, "dist/telepathy.mjs");
    if (!fs7.lstatSync(entry).isFile()) throw new Error("missing CLI bundle");
    const reported = execFileSync3(process.execPath, [entry, "--version"], {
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
  if (!dir || !running.startsWith(fs7.realpathSync(dir) + path8.sep)) return void 0;
  const entryOf = (d) => manifestOf(d).bin?.[acp.bin];
  const entry = entryOf(dir);
  if (typeof entry !== "string") return void 0;
  return updateGlobalPackage(dir, name, `${agentLabel(harness.agent)} adapter`, (d, latest) => {
    const pkg = manifestOf(d);
    if (pkg.name !== name || pkg.version !== latest || entryOf(d) !== entry) throw new Error(`the package changed its layout; run \`${acp.installHint}@latest\``);
    if (!fs7.statSync(path8.join(d, entry)).isFile()) throw new Error("its program is missing");
  }, (d) => answersInitialize(path8.join(d, entry), harness), options.dryRun);
}

// src/core/codex-hooks.ts
import { spawn as spawn4 } from "node:child_process";
import os6 from "node:os";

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
import { execFileSync as execFileSync4, spawn as spawn3 } from "node:child_process";
import fs8 from "node:fs";
import path9 from "node:path";
var USER_APPROVED = 64;
var probeMs = () => envDurationMs("TELEPATHY_GATEKEEPER_PROBE_MS", 15e3);
function executablePath(cmd, env = process.env) {
  const candidates = cmd.includes("/") ? [cmd] : (env.PATH ?? "").split(path9.delimiter).filter(Boolean).map((dir) => path9.join(dir, cmd));
  for (const file of candidates) {
    try {
      fs8.accessSync(file, fs8.constants.X_OK);
      if (fs8.statSync(file).isFile()) return fs8.realpathSync(file);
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
    value = execFileSync4("/usr/bin/xattr", ["-p", "com.apple.quarantine", file], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5e3 });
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
  const child = spawn4("codex", ["app-server"], { cwd: os6.homedir(), stdio: ["pipe", "pipe", "ignore"] });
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
  const result = await rpc.request("hooks/list", { cwds: [os6.homedir()] });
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
    }, (path14) => via = path14);
    return { ...result, via };
  } catch (err) {
    return { trusted: [], left: [], error: err.message };
  }
}

// src/core/kimi-plugin.ts
import { execFileSync as execFileSync5 } from "node:child_process";
import fs9 from "node:fs";
import path10 from "node:path";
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
    const version2 = JSON.parse(fs9.readFileSync(path10.join(root, ".kimi-plugin", "plugin.json"), "utf8")).version;
    return typeof version2 === "string" ? version2 : void 0;
  } catch {
    return void 0;
  }
}
function writeInstalled(plugins) {
  const dir = path10.join(kimiHome(), "plugins");
  fs9.mkdirSync(dir, { recursive: true });
  const final = path10.join(dir, "installed.json");
  fs9.writeFileSync(`${final}.tmp`, JSON.stringify({ version: 1, plugins }, null, 2), "utf8");
  fs9.renameSync(`${final}.tmp`, final);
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
    const managed2 = path10.join(home2, "plugins", "managed", ID);
    const current = existing ? readManifestVersion(existing.root) : void 0;
    if (existing && existing.github?.installedSha === sha && current) {
      if (options.target && isNewer(options.target, current)) throw new Error("Kimi release is still at " + current);
      return { ok: true, output: `already at ${ref.value} (${sha.slice(0, 12)})`, version: current, changed: false };
    }
    if (options.dryRun) return { ok: true, output: `would download ${owner}/${repo}@${ref.value} (${sha.slice(0, 12)}) into ${managed2}` };
    const parent = path10.dirname(managed2);
    fs9.mkdirSync(parent, { recursive: true });
    const staging = fs9.mkdtempSync(path10.join(parent, `${ID}-`));
    const previous = `${staging}-previous`;
    const archive = `${staging}.tar.gz`;
    let moved = false;
    let published = false;
    try {
      const res = await fetch(`${codeload()}/${owner}/${repo}/tar.gz/${sha}`, { signal: AbortSignal.timeout(12e4) });
      if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
      fs9.writeFileSync(archive, Buffer.from(await res.arrayBuffer()));
      execFileSync5("tar", ["-xzf", archive, "-C", staging, "--strip-components=1"], { stdio: "ignore" });
      const version2 = readManifestVersion(staging);
      if (!version2) throw new Error("the download has no .kimi-plugin/plugin.json");
      if (options.target && isNewer(options.target, version2)) throw new Error("Kimi release is still at " + version2);
      if (current && isNewer(current, version2)) throw new Error("refusing to downgrade the Kimi plugin");
      if (existing && fs9.existsSync(path10.join(existing.root, "plugin/dist/server.mjs")) && !fs9.existsSync(path10.join(staging, "plugin/dist/server.mjs"))) throw new Error("incomplete Kimi plugin");
      try {
        fs9.renameSync(managed2, previous);
        moved = true;
      } catch (err) {
        if (err.code !== "ENOENT") throw err;
      }
      fs9.renameSync(staging, managed2);
      published = true;
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const entry = {
        id: ID,
        root: fs9.realpathSync(managed2),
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
      if (moved) fs9.rmSync(previous, { recursive: true, force: true });
      const from = current && current !== version2 ? `${current} \u2192 ` : "";
      return { ok: true, output: `${existing ? "updated" : "installed"} ${from}${version2} (${ref.value}, ${sha.slice(0, 12)})`, version: version2, changed: true };
    } catch (err) {
      fs9.rmSync(published ? managed2 : staging, { recursive: true, force: true });
      if (moved) fs9.renameSync(previous, managed2);
      throw err;
    } finally {
      fs9.rmSync(archive, { force: true });
      fs9.rmSync(staging, { recursive: true, force: true });
    }
  } catch (err) {
    return { ok: false, output: err.message };
  }
}

// src/core/update-guard.ts
import fs10 from "node:fs";
import path11 from "node:path";
import { randomUUID } from "node:crypto";
function lockUpdates() {
  const file = path11.join(ensureDir(stateDir()), "auto-update.lock");
  const lock = { pid: process.pid, start: procStart(process.pid), at: (/* @__PURE__ */ new Date()).toISOString(), token: randomUUID() };
  const temp = file + "." + lock.token;
  fs10.writeFileSync(temp, JSON.stringify(lock), { flag: "wx", mode: 384 });
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        fs10.linkSync(temp, file);
        return () => {
          if (readJson(file)?.token === lock.token) fs10.rmSync(file, { force: true });
        };
      } catch (e) {
        if (e.code !== "EEXIST") throw e;
        const old = readJson(file);
        if (old && isSameProcess(old.pid, old.start)) return;
        const stat = fs10.statSync(file, { throwIfNoEntry: false });
        if (!stat) continue;
        if (!old && Date.now() - stat.mtimeMs < 6e4) return;
        if (stat.ino === fs10.statSync(file, { throwIfNoEntry: false })?.ino) fs10.rmSync(file, { force: true });
      }
    }
  } finally {
    fs10.rmSync(temp, { force: true });
  }
}
var entries = (dir) => fs10.readdirSync(dir).filter((name) => !name.startsWith("."));
var fields = ["pid", "procStart", "peerId", "address", "sessionId", "harnessSessionId", "slug"];
function sessionCheck() {
  const root = stateDir();
  const deviceFile = path11.join(root, "bridge", "device.json");
  const deviceId = readJson(deviceFile)?.id;
  const webFile = path11.join(root, "web", "server.json");
  const web = () => readJson(webFile);
  const dashboard = web();
  const active = dashboard && isSameProcess(dashboard.pid, dashboard.procStart);
  const hosts = /* @__PURE__ */ new Map();
  withProcessSnapshot(() => {
    for (const kind of ["agents", "acp-runs", "headless"]) {
      const dir = path11.join(root, kind);
      if (!fs10.existsSync(dir)) continue;
      for (const name of entries(dir)) {
        if (kind === "headless" && !name.endsWith(".json")) continue;
        const file = kind === "headless" ? path11.join(dir, name) : path11.join(dir, name, "state.json");
        const host = readJson(file);
        if (host && (!host.status || host.status === "ready") && isSameProcess(host.pid, host.procStart)) hosts.set(file, host);
      }
    }
  });
  return () => {
    const problems = [];
    if (active && !fs10.existsSync(path11.join(root, "web", "paused.json"))) {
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
          problems.push(path11.relative(root, file) + " stopped or changed identity during the update");
        }
      }
    });
    return { problems, count: new Set([...hosts.values()].map((h) => h.peerId ?? h.pid)).size };
  };
}

// src/version-check.ts
import path12 from "node:path";
var DEFAULT_URL = "https://raw.githubusercontent.com/Winterrks/telepathy/main/package.json";
var cacheFile = () => path12.join(stateDir(), "github-version.json");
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
var REPO2 = "https://github.com/Winterrks/telepathy";
var OPENCODE_SPEC2 = `telepathy@git+${REPO2}.git`;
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
      return [{ cmd: "codex", args: ["plugin", "marketplace", "upgrade", marketplace] }];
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
      return [{ cmd: "agy", args: ["plugin", "install", `${REPO2}/tree/main/antigravity`] }];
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
async function runHarnessCommand({ cmd, args, env: extra, failed }, cwd = os7.homedir(), env = process.env) {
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
  const cache2 = process.env.XDG_CACHE_HOME || path13.join(os7.homedir(), ".cache");
  const npm = isOpencodeNpmInstall(install);
  const base = path13.join(cache2, install.agent);
  const relative = path13.relative(base, install.dir).split(path13.sep);
  if (outsideIsolatedHome(base) || relative.includes("..") || !["npm", "packages"].includes(relative[0])) {
    throw new Error("plugin cache outside the active profile");
  }
  const verify = verifyReplacement(install, target);
  const stage = fs11.mkdtempSync(path13.join(base, ".telepathy-update-"));
  const env = { ...process.env, TELEPATHY_DISABLED: "1", TELEPATHY_AUTO_UPDATE: "0", XDG_CACHE_HOME: stage };
  try {
    if (npm) {
      Object.assign(env, {
        HOME: stage,
        XDG_CONFIG_HOME: path13.join(stage, "config"),
        XDG_DATA_HOME: path13.join(stage, "data"),
        XDG_STATE_HOME: path13.join(stage, "state"),
        OPENCODE_DISABLE_AUTOUPDATE: "true",
        NPM_CONFIG_IGNORE_SCRIPTS: "true"
      });
      for (const key of ["OPENCODE_CONFIG", "OPENCODE_CONFIG_CONTENT", "OPENCODE_CONFIG_DIR", "OPENCODE_DB"]) delete env[key];
    }
    const result = await runHarnessCommand(npm ? { cmd: "opencode", args: ["plugin", "add", OPENCODE_SPEC2] } : { cmd: install.agent, args: ["debug", "config"] }, npm ? stage : os7.homedir(), env);
    if (!result.ok && result.held) return result;
    const staged = path13.join(stage, install.agent);
    const parent = path13.join(staged, relative[0], relative[1]);
    const timestamp = npm && fs11.existsSync(parent) ? fs11.readdirSync(parent).filter((n) => /^\d+$/.test(n)).sort().at(-1) : void 0;
    if (npm && timestamp) relative[2] = timestamp;
    const next = path13.join(staged, ...relative);
    const pkg = readJson(path13.join(next, "package.json"));
    if (!result.ok || !pkg?.version || pkg.name !== "telepathy" || npm && !timestamp) {
      return { ok: false, output: "it didn't reinstall telepathy, so the old copy was kept." };
    }
    verify({ ...install, version: pkg.version, dir: next });
    if (npm) {
      const currentDir = path13.dirname(path13.dirname(install.dir));
      const newDir = path13.join(path13.dirname(currentDir), timestamp);
      if (fs11.existsSync(newDir) || Number(timestamp) <= Number(path13.basename(currentDir))) throw new Error("invalid OpenCode install time");
      fs11.renameSync(path13.join(parent, timestamp), newDir);
    } else {
      swapFolder(next, install.dir, () => {
        verify(installedCopy(install));
        if (install.agent === "kilo" && fs11.existsSync(next + ".json")) fs11.renameSync(next + ".json", install.dir + ".json");
      });
    }
    return { ok: true, output: "installed " + pkg.version };
  } finally {
    fs11.rmSync(stage, { recursive: true, force: true });
  }
}
async function updateInstall(install, target) {
  try {
    const steps = stepsFor(install);
    if (steps === "cache" || steps === "opencode-npm") return await refreshPackageCache(install, target);
    if (steps === "kimi") return await installKimiPlugin({ target });
    return await protectPlugin(install, target, async () => {
      let result = { ok: true, output: "" };
      for (const step of steps) if (!(result = await runHarnessCommand(step)).ok) break;
      return result;
    });
  } catch (e) {
    return { ok: false, output: errorText(e) };
  }
}
function describeUpdate(install) {
  const steps = stepsFor(install);
  if (steps === "cache") return `stage a fresh package cache and run \`${install.agent} debug config\` to reinstall`;
  if (steps === "opencode-npm") return `stage a new version alongside existing copies with \`opencode plugin add ${OPENCODE_SPEC2}\` to reinstall`;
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
      result.via === "daemon" ? `Codex: approved telepathy's ${result.trusted.length} updated hooks again; open Codex sessions picked that up.` : `Codex: approved telepathy's ${result.trusted.length} updated hooks again. Existing sessions keep their original plugin files.`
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
async function updatePlugins(options, latest, automatic) {
  const { dryRun, log } = options;
  const say = log ?? ((line) => console.log(line));
  const before = installsInScope();
  if (automatic && !latest) return false;
  if (automatic && before.every((install) => alreadyCurrent(install, latest))) {
    say(`current ${latest}; ${before.length} install(s)`);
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
      say(`- ${agentLabel(install.agent)}: ${describeUpdate(install)}`);
    }
    return true;
  }
  const failures = [];
  const held = [];
  for (const install of before) {
    if (alreadyCurrent(install, latest)) {
      say(`Updating ${agentLabel(install.agent)}\u2026 already current`);
      continue;
    }
    if (log) log(`Updating ${agentLabel(install.agent)}\u2026`);
    else process.stdout.write(`Updating ${agentLabel(install.agent)}\u2026 `);
    const result = await updateInstall(install, latest);
    if (result.ok) say("done");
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
  const code = await updateAll({ dryRun: process.argv.includes("--dry-run") });
  if (code !== 0) process.exitCode = code;
}
export {
  describeUpdate,
  latestKnown,
  replaceRetiredAdapter,
  retrustChangedCodexHooks,
  runHarnessCommand,
  updateAll,
  updateInstall,
  updateWhileLocked
};
