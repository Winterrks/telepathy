import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { updateAdapter, updateGlobalCli } from './cli-self-update.ts';
import { agentLabel } from './core/agents.ts';
import { harnesses, retiredAdapter, type Harness } from './cli/harnesses.ts';
import { trustTelepathyCodexHooks } from './core/codex-hooks.ts';
import { codexUpdateWaits, describeCodexMove, keepCodexVersion, moveCodexPlugin } from './core/codex-plugin.ts';
import { gatekeeperHold, heldNote } from './core/gatekeeper.ts';
import { installsInScope, isNewer, type Install, isOpencodeNpmInstall, outsideIsolatedHome } from './core/installs.ts';
import { installKimiPlugin } from './core/kimi-plugin.ts';
import { configuredEnv, readJson } from './core/paths.ts';
import { lockUpdates, sessionCheck } from './core/update-guard.ts';
import { errorText, installedCopy, type InstallResult, protectPlugin, swapFolder, verifyReplacement } from './core/plugin-files.ts';
import { inTestSandbox, sandboxSpawnBlock } from './core/sandbox-launch.ts';
import { buddyFailed, workbuddyAppOf, workbuddyStep } from './core/workbuddy-cli.ts';
import { cachedGithubVersion, latestGithubVersion } from './version-check.ts';

/**
 * Updates telepathy in every agent on this machine that has it installed, each with the agent's own update
 * command:
 *   node update-all.mjs [--dry-run] [--force]
 * Unlike the plugin itself, this needs the network: the agents fetch the new version from GitHub. Qwen Code
 * asks to confirm every update of a third-party extension; running this answers yes to such prompts. Running sessions
 * keep the version they started with until they restart.
 */

interface Step {
  cmd: string;
  args: string[];
  env?: Record<string, string>;
  failed?: (output: string) => boolean;
}

const REPO = 'https://github.com/Winterrks/telepathy';
const OPENCODE_SPEC = `telepathy@git+${REPO}.git`;
const STEP_TIMEOUT_MS = 180_000;

type Plan = Step[] | 'cache' | 'opencode-npm' | 'kimi' | 'codex';

/**
 * The commands that update one agent's copy; `cache` for agents that reinstall from a cleared package cache;
 * `opencode-npm` for OpenCode 2's package folder; `kimi` for Kimi Code's managed copy; `codex` moves its release tag.
 */
function stepsFor(install: Install): Plan {
  const marketplace = install.marketplace ?? 'telepathy';
  switch (install.agent) {
    case 'claude':
      return [
        { cmd: 'claude', args: ['plugin', 'marketplace', 'update', marketplace] },
        { cmd: 'claude', args: ['plugin', 'update', `telepathy@${marketplace}`] },
      ];
    case 'codex':
      return 'codex';
    case 'qwen':
      return [{ cmd: 'qwen', args: ['extensions', 'update', 'telepathy'] }];
    case 'copilot':
      return [{ cmd: 'copilot', args: ['plugin', 'update', `telepathy@${marketplace}`] }];
    case 'grok':
      return [{ cmd: 'grok', args: ['plugin', 'update', 'telepathy'] }];
    case 'cursor':
      return [{ cmd: 'cursor-agent', args: ['plugin', 'marketplace', 'update', marketplace] }];
    case 'devin':
      return [{ cmd: 'devin', args: ['plugins', 'update', 'telepathy'] }];
    case 'antigravity':
      return [{ cmd: 'agy', args: ['plugin', 'install', `${REPO}/tree/main/antigravity`] }];
    case 'opencode':
      // `opencode plugin update` (2.2) does not see a git spec ("Plugin is not configured"); 1.x has no command.
      return isOpencodeNpmInstall(install) ? 'opencode-npm' : 'cache';
    case 'kimi':
      return 'kimi';
    case 'codebuddy':
      return [
        { cmd: 'codebuddy', args: ['plugin', 'marketplace', 'update', marketplace] },
        { cmd: 'codebuddy', args: ['plugin', 'update', `telepathy@${marketplace}`], failed: buddyFailed },
      ];
    case 'workbuddy': {
      const app = workbuddyAppOf(install.dir);
      if (!app) throw new Error('the WorkBuddy app was not found in Applications');
      return [
        workbuddyStep(app, ['plugin', 'marketplace', 'update', marketplace]),
        { ...workbuddyStep(app, ['plugin', 'update', `telepathy@${marketplace}`]), failed: buddyFailed },
      ];
    }
    default:
      return 'cache';
  }
}

/**
 * Runs one step, answering "y" to any confirmation prompt (Qwen asks on every update). `held` is set when macOS
 * would hold the program for an approval on the Mac's screen, so it was not started.
 */
export async function runHarnessCommand({ cmd, args, env: extra, failed }: Step, cwd = os.homedir(), env: NodeJS.ProcessEnv = process.env): Promise<InstallResult> {
  const blocked = sandboxSpawnBlock(cmd);
  if (blocked) return { ok: false, output: blocked };
  if (cmd === 'codex' && inTestSandbox()) {
    const home = configuredEnv('CODEX_HOME');
    if (!home || outsideIsolatedHome(home)) {
      return { ok: false, output: `refusing to run codex outside the test sandbox (${home ?? 'CODEX_HOME unset'})` };
    }
  }
  // Started from here, it would wait for that click until the step times out.
  const held = await gatekeeperHold(cmd);
  if (held) return { ok: false, output: heldNote(cmd, held), held: true };
  return new Promise((resolve) => {
    let output = '';
    const child = spawn(cmd, args, { cwd, env: { ...env, ...extra }, stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => child.kill('SIGKILL'), STEP_TIMEOUT_MS);
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    child.stdin.on('error', () => {}); // the command may exit without reading
    child.stdin.write('y\n'.repeat(20));
    child.stdin.end();
    child.on('error', (err) => {
      clearTimeout(timer);
      const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
      resolve({ ok: false, output: missing ? `\`${cmd}\` is not on PATH` : err.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0 && !failed?.(output), output: code === null ? `timed out after ${STEP_TIMEOUT_MS / 1000}s` : output });
    });
  });
}

/** Fetch into a private cache first. Never remove the only working copy to force a reinstall. */
async function refreshPackageCache(install: Install, target?: string): Promise<InstallResult> {
  const cache = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
  const npm = isOpencodeNpmInstall(install);
  const base = path.join(cache, install.agent);
  const relative = path.relative(base, install.dir).split(path.sep);
  if (outsideIsolatedHome(base) || relative.includes('..') || !['npm', 'packages'].includes(relative[0])) {
    throw new Error('plugin cache outside the active profile');
  }
  const verify = verifyReplacement(install, target);
  const stage = fs.mkdtempSync(path.join(base, '.telepathy-update-'));
  const env = { ...process.env, TELEPATHY_DISABLED: '1', TELEPATHY_AUTO_UPDATE: '0', XDG_CACHE_HOME: stage };
  try {
    if (npm) {
      // plugin add writes a global config. Only the package directory comes back to the real profile.
      Object.assign(env, {
        HOME: stage, XDG_CONFIG_HOME: path.join(stage, 'config'), XDG_DATA_HOME: path.join(stage, 'data'),
        XDG_STATE_HOME: path.join(stage, 'state'), OPENCODE_DISABLE_AUTOUPDATE: 'true', NPM_CONFIG_IGNORE_SCRIPTS: 'true',
      });
      for (const key of ['OPENCODE_CONFIG', 'OPENCODE_CONFIG_CONTENT', 'OPENCODE_CONFIG_DIR', 'OPENCODE_DB']) delete (env as NodeJS.ProcessEnv)[key];
    }
    const result = await runHarnessCommand(npm ? { cmd: 'opencode', args: ['plugin', 'add', OPENCODE_SPEC] }
      : { cmd: install.agent, args: ['debug', 'config'] }, npm ? stage : os.homedir(), env);
    if (!result.ok && result.held) return result;
    const staged = path.join(stage, install.agent);
    const parent = path.join(staged, relative[0], relative[1]);
    const timestamp = npm && fs.existsSync(parent) ? fs.readdirSync(parent).filter((n) => /^\d+$/.test(n)).sort().at(-1) : undefined;
    if (npm && timestamp) relative[2] = timestamp;
    const next = path.join(staged, ...relative);
    const pkg = readJson<{ name?: string; version?: string }>(path.join(next, 'package.json'));
    if (!result.ok || !pkg?.version || pkg.name !== 'telepathy' || (npm && !timestamp)) {
      return { ok: false, output: "it didn't reinstall telepathy, so the old copy was kept." };
    }
    verify({ ...install, version: pkg.version, dir: next });
    if (npm) {
      const currentDir = path.dirname(path.dirname(install.dir));
      const newDir = path.join(path.dirname(currentDir), timestamp!);
      if (fs.existsSync(newDir) || Number(timestamp) <= Number(path.basename(currentDir))) throw new Error('invalid OpenCode install time');
      fs.renameSync(path.join(parent, timestamp!), newDir);
    } else {
      swapFolder(next, install.dir, () => {
        verify(installedCopy(install));
        // Kilo associates a sidecar containing the git revision with the unpacked package.
        if (install.agent === 'kilo' && fs.existsSync(next + '.json')) fs.renameSync(next + '.json', install.dir + '.json');
      });
    }
    return { ok: true, output: 'installed ' + pkg.version };
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }
}

/** Update only the detected Telepathy plugin, using the harness's normal installer. */
export async function updateInstall(install: Install, target?: string, force = false): Promise<InstallResult> {
  try {
    const steps = stepsFor(install);
    if (steps === 'cache' || steps === 'opencode-npm') return await refreshPackageCache(install, target);
    if (steps === 'kimi') return await installKimiPlugin({ target });
    if (steps === 'codex') {
      const waits = await codexUpdateWaits(install, target ?? 'the newest version', { force });
      if (waits) {
        await keepCodexVersion(install, runHarnessCommand);
        return { ok: true, output: waits, waits };
      }
      return await protectPlugin(install, target, () => moveCodexPlugin(install, target, runHarnessCommand));
    }
    return await protectPlugin(install, target, async () => {
      let result: InstallResult = { ok: true, output: '' };
      for (const step of steps) if (!(result = await runHarnessCommand(step)).ok) break;
      return result;
    });
  } catch (e) { return { ok: false, output: errorText(e) }; }
}

/** How `updateInstall` would update this copy, for `--dry-run`. */
export function describeUpdate(install: Install, target?: string): string {
  const steps = stepsFor(install);
  if (steps === 'cache') return `stage a fresh package cache and run \`${install.agent} debug config\` to reinstall`;
  if (steps === 'opencode-npm') return `stage a new version alongside existing copies with \`opencode plugin add ${OPENCODE_SPEC}\` to reinstall`;
  if (steps === 'codex') return describeCodexMove(install, target).map((s) => `\`${s}\``).join(', then ');
  if (steps === 'kimi') return 'download the latest release into ~/.kimi-code/plugins/managed/telepathy, as `/plugins install` does';
  return steps.map((s) => `\`${[s.cmd, ...s.args].join(' ')}\``).join(', then ');
}

/**
 * Replaces an adapter installed from a retired package (Zed's `@zed-industries/codex-acp`) with the one
 * `installHint` names. Undefined when there is nothing to replace; otherwise what happened.
 */
export async function replaceRetiredAdapter(harness: Harness, dryRun = false): Promise<{ ok: boolean; text: string } | undefined> {
  const acp = harness.acp;
  const old = acp ? retiredAdapter(acp) : undefined;
  if (!acp?.installHint || !old) return undefined;
  const [cmd, ...rest] = acp.installHint.split(' ');
  if (dryRun) return { ok: true, text: `would replace ${old} with \`${acp.installHint}\`` };
  const removed = await runHarnessCommand({ cmd: 'npm', args: ['uninstall', '-g', old] });
  const added = removed.ok ? await runHarnessCommand({ cmd, args: rest }) : removed;
  if (added.ok) return { ok: true, text: `replaced ${old}, which is no longer updated, with ${rest.at(-1)}` };
  const tail = added.output.split('\n').map((line) => line.trim()).filter(Boolean).at(-1) ?? 'failed';
  return { ok: false, text: `could not replace ${old} (${tail}); run \`npm uninstall -g ${old} && ${acp.installHint}\`` };
}

/**
 * After telepathy updates Codex's copy, its hooks show as changed and stop running until someone approves them
 * in `/hooks` again. The user approved an earlier version, so those (and only those) are approved again.
 */
export async function retrustChangedCodexHooks(say: (line: string) => void): Promise<boolean> {
  const result = await trustTelepathyCodexHooks(['modified']);
  if (result.trusted.length) {
    say(
      result.via === 'daemon'
        ? `Codex: approved telepathy's ${result.trusted.length} updated hooks again; open Codex sessions picked that up.`
        : `Codex: approved telepathy's ${result.trusted.length} updated hooks again. Codex sessions started from now on use them.`,
    );
  }
  const untrusted = result.left.filter((hook) => hook.trustStatus === 'untrusted').length;
  if (untrusted) say(`Codex: ${untrusted} telepathy hooks were never approved. Open /hooks in Codex, or run \`telepathy setup\`.`);
  if (result.error) {
    say(`Codex: could not check telepathy's hooks (${result.error}). If /hooks shows them changed, approve them there.`);
    return false;
  }
  return true;
}

const lastLine = (text: string) =>
  text
    .split('\n')
    .map((l) => l.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim())
    .filter(Boolean)
    .at(-1) ?? '';

export interface UpdateAllOptions {
  dryRun?: boolean;
  /** Update Codex's copy even while sessions are open that then get messages late until their app restarts. */
  force?: boolean;
  /**
   * Receives each line that would have gone to stdout, without a trailing newline.
   * Unset, the script prints exactly as `node update-all.mjs` always has.
   */
  log?: (line: string) => void;
}

/** GitHub's version when we can see it. A forced `TELEPATHY_LATEST_VERSION` is not cached. */
export async function latestKnown(): Promise<string | undefined> {
  if (process.env.TELEPATHY_LATEST_VERSION?.trim()) return process.env.TELEPATHY_LATEST_VERSION.trim();
  try {
    return await latestGithubVersion();
  } catch {
    return cachedGithubVersion();
  }
}

const alreadyCurrent = (install: Install, latest: string | undefined) => !!latest && !isNewer(latest, install.version);

/** Updates every install. Returns 0 when every harness updated, 1 when any failed or none were found. */
export async function updateAll(options: UpdateAllOptions = {}): Promise<number> {
  if (options.dryRun) return updateWhileLocked(options, await latestKnown());
  const release = lockUpdates();
  if (!release) {
    (options.log ?? console.error)('A Telepathy update is already running.');
    return 1;
  }
  try { return await updateWhileLocked(options, await latestKnown()); }
  finally { release(); }
}

/** Both entry points take the same lock and verify the same installations, including the CLI. */
export async function updateWhileLocked(options: UpdateAllOptions, latest?: string, automatic = false): Promise<number> {
  const dryRun = options.dryRun === true;
  const say = options.log ?? ((line: string) => console.log(line));
  const check = dryRun ? undefined : sessionCheck();
  let failed = false;
  try {
    failed = !(await updatePlugins(options, latest, automatic));
  } catch (e) {
    say('Plugin update failed: ' + errorText(e));
    failed = true;
  }
  try {
    const cli = await updateGlobalCli({ dryRun });
    if (cli) {
      say(cli.line);
      if (!cli.ok) failed = true;
    } else if (!automatic) say('No global npm installation of telepathy-cli found in this profile.');
  } catch (e) {
    say('CLI update failed: ' + errorText(e));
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
      for (const problem of problems) say('Check session continuity: ' + problem);
      failed = true;
    } else if (count) say(`Verified ${count} running session${count === 1 ? '' : 's'} with unchanged IDs.`);
  }
  return failed ? 1 : 0;
}

/** Codex refreshes a marketplace that follows main on its own, under open sessions: set it to the release it has. */
export async function keepCodex(installs: Install[], say: (line: string) => void): Promise<void> {
  for (const install of installs) {
    if (install.agent !== 'codex') continue;
    const kept = await keepCodexVersion(install, runHarnessCommand);
    if (kept && !kept.ok) say(`Codex: could not keep it at ${install.version}, so Codex may update it by itself (${lastLine(kept.output)})`);
  }
}

async function updatePlugins(options: UpdateAllOptions, latest: string | undefined, automatic: boolean): Promise<boolean> {
  const { dryRun, log } = options;
  const say = log ?? ((line: string) => console.log(line));
  const before = installsInScope();
  if (automatic && !latest) return false;
  if (automatic && before.every((install) => alreadyCurrent(install, latest))) {
    say(`current ${latest}; ${before.length} install(s)`);
    await keepCodex(before, say);
    return !before.some((i) => i.agent === 'codex') || retrustChangedCodexHooks(say);
  }
  if (!before.length) {
    say('No agent on this machine has telepathy installed.');
    return true;
  }
  say(`telepathy is installed in: ${before.map((i) => `${agentLabel(i.agent)} ${i.version}`).join(', ')}.`);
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

  const failures: string[] = [];
  const held: string[] = [];
  for (const install of before) {
    if (alreadyCurrent(install, latest)) {
      say(`Updating ${agentLabel(install.agent)}… already current`);
      await keepCodex([install], say);
      continue;
    }
    if (log) log(`Updating ${agentLabel(install.agent)}…`);
    else process.stdout.write(`Updating ${agentLabel(install.agent)}… `);
    const result = await updateInstall(install, latest, options.force);
    if (result.waits) say(result.waits);
    else if (result.ok) say('done');
    else {
      say(`failed: ${lastLine(result.output)}`);
      (result.held ? held : failures).push(agentLabel(install.agent));
    }
  }

  const after = installsInScope();
  let changed = false;
  say('\nInstalled versions:');
  for (const install of before) {
    const now = installedCopy(install, after)?.version ?? 'not found';
    if (install.version !== now) changed = true;
    say(`- ${agentLabel(install.agent)}: ${install.version === now ? now : `${install.version} → ${now}`}`);
  }
  if (changed) {
    say(
      '\nSessions that are already running keep the version they started with: restart them to load the update.',
    );
  }
  // Codex may have updated its own copy first (it refreshes marketplace plugins), which leaves the hooks changed
  // with nothing here to update: approve them whenever Codex has telepathy, not only when this run changed it.
  if (after.some((i) => i.agent === 'codex') && !held.includes(agentLabel('codex')) &&
      !failures.includes(agentLabel('codex')) && !(await retrustChangedCodexHooks(say))) failures.push('Codex hook check');
  // An ACP adapter from a package that is no longer updated (Zed's) moves to its successor.
  for (const harness of harnesses()) {
    const replaced = await replaceRetiredAdapter(harness);
    if (replaced) {
      say(`${agentLabel(harness.agent)}: ${replaced.text}.`);
      if (!replaced.ok) failures.push(agentLabel(harness.agent) + ' adapter');
    }
  }

  if (failures.length || held.length) {
    if (failures.length) say(`\nNot updated: ${failures.join(', ')}. Run their own update command to see why.`);
    if (held.length) say(`\nNot updated: ${held.join(', ')}, until macOS approves ${held.length === 1 ? 'its program' : 'their programs'} on this Mac (see above).`);
    return false;
  }
  return true;
}

/** True when this file is the process entry (`node update-all.mjs`), not a bundled import. */
function invokedAsUpdateAll(): boolean {
  const entry = process.argv[1] ?? '';
  return /(?:^|[/\\])update-all\.(?:mjs|ts|js)$/.test(entry);
}

if (invokedAsUpdateAll()) {
  const code = await updateAll({ dryRun: process.argv.includes('--dry-run'), force: process.argv.includes('--force') });
  if (code !== 0) process.exitCode = code;
}
