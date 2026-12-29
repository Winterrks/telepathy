import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { type Harness, binPath } from './cli/harnesses.ts';
import { launchEnv } from './cli/launch.ts';
import { agentLabel, withoutSessionMarkers } from './core/agents.ts';
import { errorText, swapFolder } from './core/plugin-files.ts';
import { isNewer, isolatedStateRoots, outsideIsolatedHome } from './core/installs.ts';
import { inTestSandbox, resolveOnPath, sandboxSpawnBlock } from './core/sandbox-launch.ts';
import { runHarnessCommand } from './update-all.ts';

/**
 * The `telepathy` command is the npm package `telepathy-cli`. The agents' plugins update from GitHub; the CLI only
 * from npm. When a global npm install of it exists, auto-update and `telepathy update` move it to npm's `latest`.
 * A copy run from a checkout, `npx`, or a test sandbox is not touched. The ACP adapters of Claude Code and Codex come
 * from npm too and are kept current the same way: which model `opus` is depends on the adapter's version.
 */

const PACKAGE = 'telepathy-cli';
const registry = () => (process.env.TELEPATHY_NPM_REGISTRY || 'https://registry.npmjs.org').replace(/\/$/, '');

interface Manifest {
  name?: unknown;
  version?: unknown;
  bin?: Record<string, unknown>;
  dependencies?: Record<string, unknown>;
}

const manifestOf = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as Manifest;

/** `<npm root -g>/<name>`, when npm has it installed globally. A link to a checkout does not count. */
function globalPackageDir(name: string): string | undefined {
  if (inTestSandbox()) {
    const npm = resolveOnPath('npm');
    if (!npm || !isolatedStateRoots() || outsideIsolatedHome(npm) || sandboxSpawnBlock('npm')) return undefined;
  }
  let root: string;
  try {
    root = execFileSync('npm', ['root', '-g'], { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return undefined;
  }
  const dir = path.join(root, name);
  try {
    return manifestOf(dir).name === name && !outsideIsolatedHome(dir) && fs.lstatSync(dir).isDirectory() ? dir : undefined;
  } catch {
    return undefined;
  }
}

/** `<npm root -g>/telepathy-cli`, when npm has it installed globally. */
export const globalCliDir = (): string | undefined => globalPackageDir(PACKAGE);

function installedVersion(dir: string): string | undefined {
  try {
    const { version } = manifestOf(dir);
    return typeof version === 'string' ? version : undefined;
  } catch {
    return undefined;
  }
}

async function latestVersion(name: string): Promise<string> {
  const res = await fetch(`${registry()}/${name.replace('/', '%2f')}/latest`, { signal: AbortSignal.timeout(8_000), headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`npm registry returned ${res.status}`);
  const version = ((await res.json()) as { version?: unknown }).version;
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(version)) throw new Error(`npm registry has no version for ${name}`);
  return version.trim();
}

export const latestCliVersion = (): Promise<string> => latestVersion(PACKAGE);

export interface PackageUpdate {
  ok: boolean;
  line: string;
  /** Another version is in place now, or would be after a dry run. */
  changed?: boolean;
}

/**
 * Moves the global package in `dir` to npm's `latest`. npm's bin link points into the package, so the new version is
 * installed in a folder of its own and checked there, then swapped in: what runs from it sees only a complete copy,
 * and a failed download or check leaves the old one. Never throws.
 */
async function updateGlobalPackage(
  dir: string,
  name: string,
  label: string,
  /** Throws when the package in `d` is not a working `latest`. */
  check: (d: string, latest: string) => void,
  tryOut: (d: string) => Promise<void> = async () => {},
  dryRun = false,
): Promise<PackageUpdate> {
  const current = installedVersion(dir);
  let latest: string;
  try {
    latest = await latestVersion(name);
  } catch (err) {
    return { ok: false, line: `${label}: could not check npm (${(err as Error).message})` };
  }
  if (current && !isNewer(latest, current)) return { ok: true, line: `${label}: ${current}, current` };
  if (dryRun) return { ok: true, changed: true, line: `${label}: \`npm install -g ${name}@${latest}\` (installed ${current ?? 'unknown'})` };
  let stage: string | undefined;
  try {
    stage = fs.mkdtempSync(path.join(path.dirname(dir), `.${path.basename(name)}-`));
    const result = await runHarnessCommand({
      cmd: 'npm', args: ['install', '-g', `${name}@${latest}`, '--prefix', stage, '--ignore-scripts', '--no-fund', '--no-audit', '--registry', registry()],
    });
    if (!result.ok) throw new Error(result.output.trim().split('\n').at(-1) || 'npm install failed');
    const next = path.join(stage, process.platform === 'win32' ? '' : 'lib', 'node_modules', name);
    check(next, latest);
    await tryOut(next);
    swapFolder(next, dir, () => check(dir, latest));
    return { ok: true, changed: true, line: `${label}: ${current ?? 'unknown'} → ${latest}` };
  } catch (err) {
    return { ok: false, line: `${label}: update failed (${errorText(err)})` };
  } finally { if (stage) fs.rmSync(stage, { recursive: true, force: true }); }
}

/**
 * Updates the global `telepathy-cli` when npm has a newer one. Returns a line for the log, or undefined when there
 * is no global install to update. Never throws.
 */
export async function updateGlobalCli(options: { dryRun?: boolean } = {}): Promise<PackageUpdate | undefined> {
  const dir = globalCliDir();
  if (!dir) return undefined;
  return updateGlobalPackage(dir, PACKAGE, 'telepathy CLI', (d, latest) => {
    const pkg = manifestOf(d);
    if (pkg.name !== PACKAGE || pkg.version !== latest || pkg.bin?.telepathy !== 'dist/telepathy.mjs' ||
        Object.keys(pkg.dependencies ?? {}).length) throw new Error('unexpected CLI package layout');
    const entry = path.join(d, 'dist/telepathy.mjs');
    if (!fs.lstatSync(entry).isFile()) throw new Error('missing CLI bundle');
    const reported = execFileSync(process.execPath, [entry, '--version'], {
      env: { ...process.env, TELEPATHY_AUTO_UPDATE: '0' }, encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (reported.trim() !== latest) throw new Error('CLI version verification failed');
  }, undefined, options.dryRun);
}

/** Starts the adapter and waits for its answer to `initialize`. No session, no prompt. */
function answersInitialize(entry: string, harness: Harness): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, ...(harness.acp?.args ?? [])], {
      env: { ...withoutSessionMarkers(launchEnv(harness.agent)), TELEPATHY_DISABLED: '1', TELEPATHY_AUTO_UPDATE: '0' },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const done = (err?: Error) => {
      clearTimeout(timer);
      child.kill();
      if (err) reject(err);
      else resolve();
    };
    const timer = setTimeout(() => done(new Error('the new version did not answer')), 20_000);
    let out = '';
    child.stdout.on('data', (data) => {
      out += data;
      for (const line of out.split('\n').slice(0, -1)) {
        try {
          const message = JSON.parse(line) as { id?: unknown; result?: unknown };
          if (message.id === 1) return done(message.result ? undefined : new Error('the new version refused to start'));
        } catch {
          // not a message
        }
      }
      out = out.slice(out.lastIndexOf('\n') + 1);
    });
    child.stdin.on('error', () => {});
    child.on('error', done);
    child.on('exit', () => done(new Error('the new version did not start')));
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } }) + '\n');
  });
}

/**
 * Updates this harness's ACP adapter when it is a global npm package and npm has a newer one. Undefined when there
 * is none here to update. Agents that are running keep the version they started with. Never throws.
 */
export async function updateAdapter(harness: Harness, options: { dryRun?: boolean } = {}): Promise<PackageUpdate | undefined> {
  const { acp } = harness;
  const name = acp?.adapter ? acp.installHint?.split(' ').at(-1) : undefined;
  if (!acp || !name) return undefined;
  const running = binPath(acp.bin);
  const dir = running && globalPackageDir(name);
  if (!dir || !running.startsWith(fs.realpathSync(dir) + path.sep)) return undefined;
  const entryOf = (d: string) => manifestOf(d).bin?.[acp.bin];
  const entry = entryOf(dir);
  if (typeof entry !== 'string') return undefined;
  return updateGlobalPackage(dir, name, `${agentLabel(harness.agent)} adapter`, (d, latest) => {
    const pkg = manifestOf(d);
    // npm's link keeps pointing at the old entry, so a version that moved it needs npm's own install.
    if (pkg.name !== name || pkg.version !== latest || entryOf(d) !== entry) throw new Error(`the package changed its layout; run \`${acp.installHint}@latest\``);
    if (!fs.statSync(path.join(d, entry)).isFile()) throw new Error('its program is missing');
  }, (d) => answersInitialize(path.join(d, entry), harness), options.dryRun);
}
