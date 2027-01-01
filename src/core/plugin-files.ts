import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type Install, installsInScope, isNewer, outsideIsolatedHome } from './installs.ts';
import { ensureDir, readJson, stateDir, writeJsonAtomic } from './paths.ts';

export interface InstallResult {
  ok: boolean;
  output: string;
  held?: boolean;
  /** Nothing was changed, and why: it is better done later. Not a failure. */
  waits?: string;
}

export const errorText = (err: unknown) => err instanceof Error ? err.message : String(err);

export function installedCopy(previous: Install, installs = installsInScope()): Install | undefined {
  // Both WorkBuddy apps can have a copy: the one this replaces is in the same config folder.
  const app = (i: Install) => i.agent === 'workbuddy' ? path.resolve(i.dir).split(path.join('plugins', 'cache'))[0] : '';
  const candidates = installs.filter((i) => i.agent === previous.agent && i.marketplace === previous.marketplace && app(i) === app(previous));
  return candidates.find((i) => path.resolve(i.dir) === path.resolve(previous.dir)) ??
    (candidates.length === 1 ? candidates[0] : undefined);
}

const runtimeFiles = ['dist/server.mjs', 'dist/hook.mjs', 'dist/agent.mjs', 'dist/web.mjs', 'dist/opencode.mjs',
  'plugin/dist/server.mjs', 'plugin/dist/agent.mjs', 'plugin/dist/opencode.mjs', 'plugin/dist/web.mjs'];

/** Record the entry points this installation actually uses, before the vendor changes its folder. */
export function verifyReplacement(install: Install, target?: string) {
  const files = runtimeFiles.filter((file) => fs.existsSync(path.join(install.dir, file)));
  return (next: Install | undefined) => {
    if (!next || !fs.existsSync(next.dir)) throw new Error('plugin missing after update');
    if (!isNewer(next.version, install.version) || (target && isNewer(target, next.version))) {
      throw new Error('found ' + next.version + ' after update, expected ' + (target ?? 'a newer version'));
    }
    for (const file of files) {
      const stat = fs.statSync(path.join(next.dir, file), { throwIfNoEntry: false });
      if (!stat?.isFile() || !stat.size) throw new Error('incomplete plugin, missing ' + file);
    }
    if (install.agent === 'codex' && files.length) {
      const manifest = readJson<{ version?: string }>(path.join(next.dir, '.codex-plugin/plugin.json'));
      if (manifest?.version !== next.version) throw new Error('Codex manifest does not match the installed version');
    }
  };
}

const version = /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/;
const copy = (src: string, dest: string) => fs.cpSync(src, dest, { recursive: true, verbatimSymlinks: true, force: false, errorOnExist: true });
const folder = (dir: string) => fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() === true;

/** Publish a complete directory. If a rename fails, put the original back before returning. */
export function swapFolder(src: string, dest: string, verify?: () => void) {
  const parent = ensureDir(path.dirname(dest));
  const temp = fs.mkdtempSync(path.join(parent, '.tp-swap-'));
  const next = path.join(temp, 'next');
  const prior = path.join(temp, 'prior');
  try {
    copy(src, next);
    if (fs.existsSync(dest)) fs.renameSync(dest, prior);
    try {
      fs.renameSync(next, dest);
      verify?.();
    } catch (err) {
      if (!fs.existsSync(next) && fs.existsSync(dest)) fs.renameSync(dest, next);
      if (fs.existsSync(prior)) fs.renameSync(prior, dest);
      throw err;
    }
    fs.rmSync(prior, { recursive: true, force: true });
  } finally {
    if (!fs.existsSync(prior)) fs.rmSync(temp, { recursive: true, force: true });
  }
}

/** Only installer-owned roots are rollback targets. A local checkout in a project config is never replaced. */
function managed(install: Install): 'fixed' | 'versions' | undefined {
  const { dir, agent } = install;
  if (!folder(dir) || outsideIsolatedHome(dir)) return;
  if (agent === 'qwen' || agent === 'antigravity') return 'fixed';
  if (agent === 'copilot' && path.basename(dir) === 'telepathy' &&
      path.basename(path.dirname(path.dirname(dir))) === 'installed-plugins') return 'fixed';
  if (agent === 'grok') {
    const repo = path.basename(dir) === 'plugin' ? path.dirname(dir) : dir;
    if (path.basename(path.dirname(repo)) === 'installed-plugins') return 'fixed';
  }
  if (agent === 'cursor' && path.basename(path.dirname(dir)) === 'telepathy') return 'versions';
  if (!version.test(path.basename(dir))) return;
  const parent = path.dirname(dir);
  if (agent === 'devin' && /telepathy/i.test(path.basename(parent))) return 'versions';
  if (agent === 'codex' && path.basename(parent) === 'telepathy') return 'versions';
  if ((agent === 'codebuddy' || agent === 'workbuddy') && path.basename(parent) === 'telepathy' &&
      path.basename(path.dirname(path.dirname(parent))) === 'cache') return 'versions';
  if (agent === 'claude') {
    const cache = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'plugins', 'cache');
    if (path.basename(parent) === 'telepathy' && path.dirname(path.dirname(parent)) === cache) return 'versions';
  }
}

/**
 * Some marketplace commands prune all prior versions, even those used by a running MCP server.
 * Keep those exact paths readable. Do not copy peer state, roll back other plugins, or restart a client.
 */
export async function protectPlugin(install: Install, target: string | undefined, change: () => Promise<InstallResult>): Promise<InstallResult> {
  const mode = managed(install);
  const verify = verifyReplacement(install, target);
  const parent = path.dirname(install.dir);
  const saved = new Map<string, string>();
  const isRelease = (name: string) => install.agent === 'cursor' ? /^[a-f0-9]{40}$/i.test(name) : version.test(name);
  const root = fs.mkdtempSync(path.join(ensureDir(stateDir()), 'update-'));
  const registry = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'plugins/installed_plugins.json');
  const key = 'telepathy@' + install.marketplace;
  type Registry = { plugins: Record<string, unknown> };
  const entry = mode && install.agent === 'claude' ? readJson<Registry>(registry)?.plugins?.[key] : undefined;
  let preserve = false;
  try {
    const versions = mode === 'versions' ? fs.readdirSync(parent).filter(isRelease) : [];
    const dirs = mode === 'fixed' ? [install.dir] : versions.map((name) => path.join(parent, name));
    for (const dir of dirs) {
      if (!folder(dir)) continue;
      const to = path.join(root, String(saved.size));
      copy(dir, to);
      saved.set(dir, to);
    }
    let result: InstallResult;
    try {
      result = await change();
      if (result.ok) verify(installedCopy(install));
    } catch (e) { result = { ok: false, output: errorText(e) }; }
    try {
      if (!result.ok && mode === 'versions' && folder(parent)) {
        // Only discard newly staged versions of this plugin. Siblings and pre-existing releases stay put.
        for (const v of fs.readdirSync(parent)) {
          if (!isRelease(v) || versions.includes(v)) continue;
          const dir = path.join(parent, v);
          if (folder(dir)) fs.rmSync(dir, { recursive: true, force: true });
        }
      }
      for (const [dir, backup] of saved) {
        if (!fs.existsSync(dir) || (!result.ok && !result.held && dir === install.dir)) {
          swapFolder(backup, dir);
        } else if (mode === 'versions' && folder(dir)) {
          // A vendor can empty the old directory while leaving the directory itself behind.
          for (const file of runtimeFiles) {
            const source = path.join(backup, file);
            const dest = path.join(dir, file);
            if (fs.existsSync(source) && !fs.existsSync(dest)) {
              ensureDir(path.dirname(dest));
              fs.copyFileSync(source, dest, fs.constants.COPYFILE_EXCL);
            }
          }
        }
      }
      if (!result.ok && entry && !outsideIsolatedHome(registry)) {
        const current = readJson<Registry>(registry);
        if (current?.plugins && JSON.stringify(current.plugins[key]) !== JSON.stringify(entry)) {
          current.plugins[key] = entry;
          writeJsonAtomic(registry, current);
        }
      }
    } catch (e) {
      preserve = true;
      throw new Error('could not restore plugin files (' + errorText(e) + '), backup kept in ' + root);
    }
    return result;
  } finally {
    if (!preserve) fs.rmSync(root, { force: true, recursive: true });
  }
}
