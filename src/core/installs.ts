import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Agent } from './agents.ts';
import { configuredEnv, readJson } from './paths.ts';

/** One agent's installed copy of telepathy, found on disk. */
export interface Install {
  agent: Agent;
  version: string;
  /** The folder the agent loads telepathy from. */
  dir: string;
  /** Marketplace the plugin came from, for agents that install from one (`telepathy@<marketplace>`). */
  marketplace?: string;
}

const home = () => os.homedir();
const cacheHome = () => process.env.XDG_CACHE_HOME || path.join(home(), '.cache');
const dataHome = () => process.env.XDG_DATA_HOME || path.join(home(), '.local', 'share');

/**
 * Canonical path, including when the last component does not exist yet.
 * On macOS `/var` is a symlink to `/private/var`. A missing `TELEPATHY_HOME` used to stay
 * under `/var` while an existing install dir realpath'd to `/private/var`, so the sandbox
 * install looked outside the sandbox and a sibling temp dir could look inside it.
 */
function resolveReal(dir: string): string {
  const abs = path.resolve(dir);
  const missing: string[] = [];
  let current = abs;
  while (current !== path.dirname(current)) {
    try {
      return path.join(fs.realpathSync(current), ...missing);
    } catch {
      missing.unshift(path.basename(current));
      current = path.dirname(current);
    }
  }
  return abs;
}

/** `/tmp` and the passwd home are not a sandbox. A directory under them can be. */
function genericDir(dir: string): boolean {
  const normalized = resolveReal(dir);
  if (normalized === path.parse(normalized).root) return true;
  const generic = ['/tmp', '/var', '/private', '/private/tmp', '/var/tmp', '/private/var'];
  if (generic.includes(normalized)) return true;
  try {
    const tmp = resolveReal(os.tmpdir());
    if (normalized === tmp || normalized === path.dirname(tmp)) return true;
  } catch {
    // tmpdir is unreadable
  }
  return false;
}

/**
 * Roots whose installs auto-update may touch. Unset when `TELEPATHY_HOME` is the user's own
 * `~/.telepathy` (or is unset): that is the real profile, and every install on the machine is in scope.
 * A different `TELEPATHY_HOME` is a sandbox. Installs outside it, including the real `~/.claude`, are not.
 */
export function isolatedStateRoots(): string[] | undefined {
  const explicit = configuredEnv('TELEPATHY_HOME');
  if (!explicit) return undefined;
  const state = resolveReal(explicit);
  let passwd = path.resolve(os.userInfo().homedir);
  try {
    passwd = fs.realpathSync(passwd);
  } catch {
    // keep the unresolved home
  }
  if (state === resolveReal(path.join(passwd, '.telepathy'))) return undefined;
  const parent = path.dirname(state);
  const roots = [genericDir(parent) || parent === passwd ? state : parent];
  let apparent = path.resolve(os.homedir());
  try {
    apparent = fs.realpathSync(apparent);
  } catch {
    // keep it
  }
  const covered = roots.some((root) => apparent === root || apparent.startsWith(root + path.sep));
  if (apparent !== passwd && !covered) roots.push(apparent);
  return roots;
}

function inRoots(dir: string, roots: string[]): boolean {
  const resolved = resolveReal(dir);
  return roots.some((root) => resolved === root || resolved.startsWith(root + path.sep));
}

/** True when `dir` is outside the sandbox `TELEPATHY_HOME` selects. A real profile has no sandbox. */
export function outsideIsolatedHome(dir: string): boolean {
  const roots = isolatedStateRoots();
  if (!roots) return false;
  return !inRoots(dir, roots);
}

function readVersion(file: string): string | undefined {
  try {
    const version = (JSON.parse(fs.readFileSync(file, 'utf8')) as { version?: unknown }).version;
    return typeof version === 'string' ? version : undefined;
  } catch {
    return undefined;
  }
}

/** Antigravity's manifest has no version; the bundled server has it built in, with or without `var`. */
function builtVersion(dir: string): string | undefined {
  try {
    return /^\s*(?:var )?VERSION = (?:true \? )?"(\d+\.\d+\.\d+[^"]*)"/m.exec(fs.readFileSync(path.join(dir, 'dist', 'server.mjs'), 'utf8'))?.[1];
  } catch {
    return undefined;
  }
}

const list = (dir: string) => {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
};

const versionParts = (v: string) => v.split(/[.-]/).map((n) => Number.parseInt(n, 10) || 0);

/** Whether version `a` is newer than `b`. */
export function isNewer(a: string, b: string): boolean {
  const [x, y] = [versionParts(a), versionParts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return false;
}

function newestOf(installs: Install[]): Install | undefined {
  return installs.reduce<Install | undefined>((best, i) => (!best || isNewer(i.version, best.version) ? i : best), undefined);
}

function claude(): Install[] {
  const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(home(), '.claude');
  let plugins: Record<string, { version?: string; installPath?: string }[]> = {};
  try {
    plugins = JSON.parse(fs.readFileSync(path.join(configDir, 'plugins', 'installed_plugins.json'), 'utf8')).plugins ?? {};
  } catch {
    return [];
  }
  return Object.entries(plugins)
    .filter(([key]) => key.startsWith('telepathy@'))
    .flatMap(([key, entries]) =>
      (entries ?? [])
        .filter((e) => e.version && e.installPath)
        .map((e) => ({ agent: 'claude' as const, version: e.version as string, dir: e.installPath as string, marketplace: key.slice('telepathy@'.length) })),
    );
}

/** The app's own config folders. A machine can have both, the international app and the mainland one. */
export const workbuddyDirs = () => ['.workbuddy-ai', '.workbuddy'].map((dir) => path.join(home(), dir));

/** CodeBuddy Code and WorkBuddy keep Claude Code's `installed_plugins.json`, each in its own config folder. */
function buddy(agent: 'codebuddy' | 'workbuddy'): Install[] {
  const dirs = agent === 'workbuddy' ? workbuddyDirs() : [configuredEnv('CODEBUDDY_CONFIG_DIR') || path.join(home(), '.codebuddy')];
  return dirs.flatMap((dir) => {
    const record = readJson<{ plugins?: Record<string, { version?: string; installPath?: string }[]> }>(path.join(dir, 'plugins', 'installed_plugins.json'));
    return Object.entries(record?.plugins ?? {})
      .filter(([key]) => key.startsWith('telepathy@'))
      .flatMap(([key, entries]) =>
        (Array.isArray(entries) ? entries : [])
          .filter((e) => e.version && e.installPath)
          .map((e) => ({ agent, version: e.version as string, dir: e.installPath as string, marketplace: key.slice('telepathy@'.length) })),
      );
  });
}

/** Codex keeps each version it installed in `<CODEX_HOME>/plugins/cache/<marketplace>/telepathy/<version>`. */
function codex(): Install[] {
  const cache = path.join(process.env.CODEX_HOME || path.join(home(), '.codex'), 'plugins', 'cache');
  return list(cache).flatMap((marketplace) => {
    const parent = path.join(cache, marketplace, 'telepathy');
    const newest = newestOf(list(parent).filter((v) => /^\d+\.\d+\.\d+/.test(v))
      .map((version) => ({ agent: 'codex' as const, version, dir: path.join(parent, version), marketplace })));
    return newest ? [newest] : [];
  });
}

function extension(agent: 'qwen'): Install[] {
  const dir = path.join(home(), `.${agent}`, 'extensions', 'telepathy');
  const version = readVersion(path.join(dir, `${agent}-extension.json`));
  return version ? [{ agent, version, dir }] : [];
}

const COPILOT_MANIFESTS = ['.github/plugin/plugin.json', '.plugin/plugin.json', 'plugin.json', '.claude-plugin/plugin.json'];

function manifestAt(dir: string): { name?: string; version?: string } | undefined {
  for (const rel of COPILOT_MANIFESTS) {
    const body = readJson<{ name?: unknown; version?: unknown }>(path.join(dir, rel));
    if (!body) continue;
    const name = typeof body.name === 'string' ? body.name : undefined;
    const version = typeof body.version === 'string' ? body.version : undefined;
    if (!name && !version) continue;
    return { name, version };
  }
  return undefined;
}

function asCopilotInstall(dir: string, marketplace: string | undefined, version?: string): Install | undefined {
  const manifest = manifestAt(dir);
  if (manifest?.name && manifest.name !== 'telepathy') return undefined;
  const found = manifest?.version ?? version;
  if (!found) return undefined;
  // A config record already named telepathy. A folder counts when its manifest does, or when it is named telepathy.
  const named = manifest?.name === 'telepathy' || path.basename(dir) === 'telepathy' || (!manifest && version !== undefined);
  if (!named) return undefined;
  return { agent: 'copilot', version: found, dir, ...(marketplace ? { marketplace } : {}) };
}

/** Marketplace copies plus `_direct/<source>` and `local/<name>`, where the child folder is the plugin. */
function copilotTree(root: string): Install[] {
  return list(root).flatMap((marketplace) => {
    const marketName = marketplace === '_direct' ? undefined : marketplace;
    return list(path.join(root, marketplace)).flatMap((child) => {
      const install = asCopilotInstall(path.join(root, marketplace, child), marketName);
      return install ? [install] : [];
    });
  });
}

function stringField(record: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

/** A local-folder install: `cache_path`, or `source: { source: "local", path }`. */
function installFromRecord(entry: unknown): Install | undefined {
  if (!entry || typeof entry !== 'object') return undefined;
  const record = entry as Record<string, unknown>;
  if (record.name !== 'telepathy' || record.enabled === false) return undefined;
  const source = record.source;
  let sourcePath: string | undefined;
  if (source && typeof source === 'object') {
    const body = source as { source?: unknown; path?: unknown };
    const kind = typeof body.source === 'string' ? body.source : '';
    if (typeof body.path === 'string' && (!kind || kind === 'local' || kind === 'directory')) sourcePath = body.path;
  }
  const dir = [stringField(record, 'cache_path', 'cachePath'), sourcePath].find((candidate) => candidate && fs.existsSync(candidate));
  if (!dir) return undefined;
  const marketplace = typeof record.marketplace === 'string' && record.marketplace && record.marketplace !== 'local' ? record.marketplace : undefined;
  const version = typeof record.version === 'string' ? record.version : undefined;
  return asCopilotInstall(dir, marketplace, version);
}

function installsFromConfigFile(file: string): Install[] {
  const body = readJson<Record<string, unknown>>(file);
  if (!body) return [];
  const lists = [body.installedPlugins, body.installed_plugins].filter(Array.isArray) as unknown[][];
  return lists.flatMap((list) => list.flatMap((entry) => {
    const install = installFromRecord(entry);
    return install ? [install] : [];
  }));
}

/** Directory marketplaces (`extraKnownMarketplaces`) whose source is a local folder. */
function marketplaceDirs(file: string, base: string): string[] {
  const markets = readJson<Record<string, unknown>>(file)?.extraKnownMarketplaces;
  if (!markets || typeof markets !== 'object') return [];
  const dirs: string[] = [];
  for (const value of Object.values(markets)) {
    if (!value || typeof value !== 'object') continue;
    const source = (value as { source?: unknown }).source;
    if (!source || typeof source !== 'object') continue;
    const body = source as { source?: unknown; path?: unknown };
    const kind = typeof body.source === 'string' ? body.source : '';
    if (typeof body.path !== 'string' || !body.path) continue;
    if (kind && kind !== 'directory' && kind !== 'local') continue;
    dirs.push(path.resolve(base, body.path));
  }
  return dirs;
}

function pluginsInFolder(dir: string, marketplace?: string): Install[] {
  const own = asCopilotInstall(dir, marketplace);
  const children = list(dir).flatMap((child) => {
    const install = asCopilotInstall(path.join(dir, child), marketplace);
    return install ? [install] : [];
  });
  return [...(own ? [own] : []), ...children];
}

/** Working directory `telepathy run --cwd` will give Copilot. Relative plugin paths resolve against it. */
function launchCwd(argv: string[] = process.argv): string {
  let cwd = process.cwd();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--cwd' && argv[i + 1] && !argv[i + 1].startsWith('--')) cwd = path.resolve(argv[++i]);
    else if (arg.startsWith('--cwd=')) cwd = path.resolve(arg.slice('--cwd='.length));
  }
  return cwd;
}

/** `--plugin-dir <path>` and `--plugin-dir=<path>` on this process. */
function pluginDirsFromArgv(argv: string[] = process.argv): string[] {
  const cwd = launchCwd(argv);
  const dirs: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--plugin-dir' && argv[i + 1] && !argv[i + 1].startsWith('-')) dirs.push(path.resolve(cwd, argv[++i]));
    else if (arg.startsWith('--plugin-dir=')) dirs.push(path.resolve(cwd, arg.slice('--plugin-dir='.length)));
  }
  return dirs;
}

function copilotConfigDirs(): string[] {
  const dirs: string[] = [];
  const add = (dir: string | undefined) => {
    if (!dir) return;
    const resolved = path.resolve(dir);
    if (!dirs.includes(resolved)) dirs.push(resolved);
  };
  add(configuredEnv('COPILOT_HOME'));
  add(path.join(home(), '.copilot'));
  // A sandbox keeps its own Copilot config next to TELEPATHY_HOME, which is not ~/.copilot.
  add(configuredEnv('TELEPATHY_HOME') ? path.join(configuredEnv('TELEPATHY_HOME') as string, '.copilot') : undefined);
  for (const root of isolatedStateRoots() ?? []) add(path.join(root, '.copilot'));
  return dirs;
}

function dedupeInstalls(installs: Install[]): Install[] {
  const byDir = new Map<string, Install>();
  for (const install of installs) {
    let key = install.dir;
    try {
      key = resolveReal(install.dir);
    } catch {
      // keep the path we have
    }
    const prev = byDir.get(key);
    if (!prev || (install.marketplace && !prev.marketplace && !isNewer(prev.version, install.version)) || isNewer(install.version, prev.version)) {
      byDir.set(key, install);
    }
  }
  return [...byDir.values()];
}

/**
 * Copilot loads plugins from `COPILOT_HOME` (default `~/.copilot`), from a local folder recorded in
 * `config.json`, from `--plugin-dir`, and from a config that lives under the active `TELEPATHY_HOME`.
 * Looking only at `~/.copilot/installed-plugins/<marketplace>/telepathy` misses those and a second peer is registered.
 */
function copilot(): Install[] {
  const configs = copilotConfigDirs();
  const fromConfigs = configs.flatMap((dir) => [
    ...copilotTree(path.join(dir, 'installed-plugins')),
    ...installsFromConfigFile(path.join(dir, 'config.json')),
    ...installsFromConfigFile(path.join(dir, 'settings.json')),
    ...marketplaceDirs(path.join(dir, 'settings.json'), dir).flatMap((folder) => pluginsInFolder(folder)),
  ]);
  const cwd = launchCwd();
  const projectSettings = [path.join(cwd, '.github', 'copilot', 'settings.json'), path.join(cwd, '.github', 'copilot', 'settings.local.json')];
  const fromProject = projectSettings.flatMap((file) => [
    ...installsFromConfigFile(file),
    ...marketplaceDirs(file, cwd).flatMap((folder) => pluginsInFolder(folder)),
  ]);
  const fromArgs = pluginDirsFromArgv().flatMap((dir) => pluginsInFolder(dir));
  return dedupeInstalls([...fromConfigs, ...fromProject, ...fromArgs]);
}

/** Devin keeps `<data>/devin/cli/plugins/cache/<source>/<version>`. */
function devin(): Install[] {
  const cache = path.join(dataHome(), 'devin', 'cli', 'plugins', 'cache');
  const found = list(cache)
    .filter((name) => /telepathy/i.test(name))
    .flatMap((name) =>
      list(path.join(cache, name)).flatMap((version) => {
        const dir = path.join(cache, name, version);
        const manifest = readVersion(path.join(dir, '.devin-plugin', 'plugin.json'));
        return manifest ? [{ agent: 'devin' as const, version: manifest, dir }] : [];
      }),
    );
  const newest = newestOf(found);
  return newest ? [newest] : [];
}

/**
 * The same plugin loads in the App, CLI, and IDE. `agy plugin install` stages a copy under the CLI plugins
 * directory; a manual install lives in `~/.gemini/config/plugins/telepathy`. The newest of those is the copy
 * update and status report. A leftover Gemini CLI extension is not an install.
 */
function antigravity(): Install[] {
  const dirs = [
    path.join(home(), '.gemini', 'config', 'plugins', 'telepathy'),
    path.join(home(), '.gemini', 'antigravity-cli', 'plugins', 'telepathy'),
  ];
  const found = dirs.flatMap((dir) => {
    const version = builtVersion(dir);
    return version ? [{ agent: 'antigravity' as const, version, dir }] : [];
  });
  const newest = newestOf(found);
  return newest ? [newest] : [];
}

/** Kimi Code's home: `KIMI_CODE_HOME`, else `~/.kimi-code`. */
export const kimiHome = () => process.env.KIMI_CODE_HOME || path.join(home(), '.kimi-code');

/** One entry of Kimi Code's `plugins/installed.json`, as its own installer writes it. */
export interface KimiPluginEntry {
  id: string;
  root: string;
  source?: 'github' | 'zip-url' | 'local-path' | string;
  enabled?: boolean;
  installedAt?: string;
  updatedAt?: string;
  originalSource?: string;
  capabilities?: unknown;
  github?: { owner: string; repo: string; ref: { kind: string; value: string }; installedSha?: string };
}

export function readKimiInstalled(): { version: number; plugins: KimiPluginEntry[] } | undefined {
  const file = readJson<{ version?: number; plugins?: unknown }>(path.join(kimiHome(), 'plugins', 'installed.json'));
  if (!file || !Array.isArray(file.plugins)) return undefined;
  return { version: file.version ?? 1, plugins: file.plugins as KimiPluginEntry[] };
}

/** Kimi Code loads only what `installed.json` lists, from that entry's root. A folder alone is not an install. */
function kimi(): Install[] {
  const entry = readKimiInstalled()?.plugins.find((plugin) => plugin?.id === 'telepathy');
  if (!entry || typeof entry.root !== 'string') return [];
  const version = readVersion(path.join(entry.root, '.kimi-plugin', 'plugin.json'));
  return version ? [{ agent: 'kimi', version, dir: entry.root }] : [];
}

/**
 * OpenCode 2 installs a package plugin into `npm/<target folder>/<install time>/node_modules/<name>`, with a target
 * folder such as `git-telepathy-1869ef84f4ac` for a GitHub install.
 */
function opencodeNpmCache(): string[] {
  const npm = path.join(cacheHome(), 'opencode', 'npm');
  return list(npm)
    .filter((name) => /telepathy/i.test(name))
    .flatMap((name) => list(path.join(npm, name)).map((install) => path.join(npm, name, install, 'node_modules', 'telepathy')))
    .filter((dir) => fs.existsSync(path.join(dir, 'package.json')));
}

/** Whether this is OpenCode 2's timestamped npm cache. */
export const isOpencodeNpmInstall = (install: Install) =>
  install.agent === 'opencode' && install.dir.startsWith(path.join(cacheHome(), 'opencode', 'npm') + path.sep);

/** OpenCode and Kilo Code install the npm package from GitHub into their package cache. */
function packageCache(agent: 'opencode' | 'kilo'): Install[] {
  const packages = path.join(cacheHome(), agent, 'packages');
  const candidates =
    agent === 'opencode'
      ? [...opencodeNpmCache(), ...list(packages)
          .filter((name) => name.startsWith('telepathy@'))
          .flatMap((name) => {
            // `telepathy@git+https:` holds nested folders mirroring the rest of the URL.
            const found: string[] = [];
            const walk = (dir: string, depth: number) => {
              if (fs.existsSync(path.join(dir, 'node_modules', 'telepathy', 'package.json'))) found.push(path.join(dir, 'node_modules', 'telepathy'));
              else if (depth < 4) for (const sub of list(dir)) walk(path.join(dir, sub), depth + 1);
            };
            walk(path.join(packages, name), 0);
            return found;
          })]
      : list(path.join(packages, 'git'))
          .filter((name) => /telepathy/i.test(name) && !name.endsWith('.json'))
          .map((name) => path.join(packages, 'git', name));
  const found = candidates.flatMap((dir) => {
    const version = readVersion(path.join(dir, 'package.json'));
    return version ? [{ agent, version, dir }] : [];
  });
  const newest = newestOf(found);
  return newest ? [newest] : [];
}

function grok(): Install[] {
  const root = path.join(process.env.GROK_HOME || path.join(home(), '.grok'), 'installed-plugins');
  const registry = readJson<{ repos?: Record<string, { path?: string; plugins?: Record<string, unknown> }> }>(path.join(root, 'registry.json'));
  return Object.values(registry?.repos ?? {}).flatMap((repo) => {
    if (!repo.plugins?.telepathy || !repo.path || path.dirname(repo.path) !== root) return [];
    for (const dir of [repo.path, path.join(repo.path, 'plugin')]) {
      const manifest = readJson<{ name?: string; version?: string }>(path.join(dir, '.grok-plugin/plugin.json'));
      if (manifest?.name === 'telepathy' && manifest.version) return [{ agent: 'grok' as const, dir, version: manifest.version }];
    }
    return [];
  });
}

/** Marketplace indexes are not plugin installs. Only count Cursor's installed cache. */
function cursor(): Install[] {
  const cache = path.join(home(), '.cursor', 'plugins', 'cache');
  return list(cache).flatMap((marketplace) => {
    const parent = path.join(cache, marketplace, 'telepathy');
    const newest = newestOf(list(parent).flatMap((hash) => {
      const dir = path.join(parent, hash);
      const manifest = readJson<{ name?: string; version?: string }>(path.join(dir, '.cursor-plugin/plugin.json'));
      return manifest?.name === 'telepathy' && manifest.version
        ? [{ agent: 'cursor' as const, dir, marketplace, version: manifest.version }] : [];
    }));
    return newest ? [newest] : [];
  });
}

/** Shared Claude imports need just one update. Count separate Grok and Cursor installs as well. */
export function findInstalls(): Install[] {
  return [
    ...claude(),
    ...codex(),
    ...extension('qwen'),
    ...copilot(),
    ...grok(),
    ...cursor(),
    ...devin(),
    ...antigravity(),
    ...packageCache('opencode'),
    ...packageCache('kilo'),
    ...kimi(),
    ...buddy('codebuddy'),
    ...buddy('workbuddy'),
  ];
}

/**
 * Installs auto-update may change. A `TELEPATHY_HOME` other than `~/.telepathy` is a sandbox:
 * a copy whose directory is outside that tree, including the real `~/.claude`, is left alone.
 */
export function installsInScope(installs: Install[] = findInstalls()): Install[] {
  const roots = isolatedStateRoots();
  if (!roots) return installs;
  return installs.filter((install) => inRoots(install.dir, roots));
}

/** The newest version among the installs and `also` (the running build's). */
export function newestVersion(installs: Install[], also?: string): string | undefined {
  return [...installs.map((i) => i.version), ...(also ? [also] : [])].reduce<string | undefined>(
    (best, v) => (!best || isNewer(v, best) ? v : best),
    undefined,
  );
}
