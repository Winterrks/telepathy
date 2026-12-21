import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { errorText, swapFolder } from './core/plugin-files.ts';
import { isNewer, isolatedStateRoots, outsideIsolatedHome } from './core/installs.ts';
import { inTestSandbox, resolveOnPath, sandboxSpawnBlock } from './core/sandbox-launch.ts';
import { runHarnessCommand } from './update-all.ts';

/**
 * The `telepathy` command is the npm package `telepathy-cli`. The agents' plugins update from GitHub; the CLI only
 * from npm. When a global npm install of it exists, auto-update and `telepathy update` move it to npm's `latest`.
 * A copy run from a checkout, `npx`, or a test sandbox is not touched.
 */

const PACKAGE = 'telepathy-cli';
const registry = () => (process.env.TELEPATHY_NPM_REGISTRY || 'https://registry.npmjs.org').replace(/\/$/, '');

/** `<npm root -g>/telepathy-cli`, when npm has it installed globally. */
export function globalCliDir(): string | undefined {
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
  const dir = path.join(root, PACKAGE);
  try {
    const name = (JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { name?: unknown }).name;
    return name === PACKAGE && !outsideIsolatedHome(dir) && fs.lstatSync(dir).isDirectory() ? dir : undefined;
  } catch {
    return undefined;
  }
}

function installedVersion(dir: string): string | undefined {
  try {
    const version = (JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { version?: unknown }).version;
    return typeof version === 'string' ? version : undefined;
  } catch {
    return undefined;
  }
}

export async function latestCliVersion(): Promise<string> {
  const res = await fetch(`${registry()}/${PACKAGE}/latest`, { signal: AbortSignal.timeout(8_000), headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`npm registry returned ${res.status}`);
  const version = ((await res.json()) as { version?: unknown }).version;
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(version)) throw new Error('npm registry has no version for telepathy-cli');
  return version.trim();
}

/**
 * Updates the global `telepathy-cli` when npm has a newer one. Returns a line for the log, or undefined when there
 * is no global install to update. Never throws.
 */
export async function updateGlobalCli(options: { dryRun?: boolean } = {}): Promise<{ ok: boolean; line: string } | undefined> {
  const dir = globalCliDir();
  if (!dir) return undefined;
  const current = installedVersion(dir);
  let latest: string;
  try {
    latest = await latestCliVersion();
  } catch (err) {
    return { ok: false, line: `telepathy CLI: could not check npm (${(err as Error).message})` };
  }
  if (current && !isNewer(latest, current)) return { ok: true, line: `telepathy CLI: ${current}, current` };
  if (options.dryRun) return { ok: true, line: `telepathy CLI: \`npm install -g ${PACKAGE}@${latest}\` (installed ${current ?? 'unknown'})` };
  // The npm bin points into this package. Stage the dependency-free CLI separately so the
  // running bridge observes only a complete bundle and a failed download cannot remove its entry.
  let stage: string | undefined;
  const check = (d: string) => {
    const pkg = JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8'));
    if (pkg.name !== PACKAGE || pkg.version !== latest || pkg.bin?.telepathy !== 'dist/telepathy.mjs' ||
        Object.keys(pkg.dependencies ?? {}).length) throw new Error('unexpected CLI package layout');
    const entry = path.join(d, 'dist/telepathy.mjs');
    if (!fs.lstatSync(entry).isFile()) throw new Error('missing CLI bundle');
    const reported = execFileSync(process.execPath, [entry, '--version'], {
      env: { ...process.env, TELEPATHY_AUTO_UPDATE: '0' }, encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (reported.trim() !== latest) throw new Error('CLI version verification failed');
  };
  try {
    stage = fs.mkdtempSync(path.join(path.dirname(dir), '.telepathy-cli-'));
    const result = await runHarnessCommand({
      cmd: 'npm', args: ['install', '-g', PACKAGE + '@' + latest, '--prefix', stage, '--ignore-scripts', '--no-fund', '--no-audit', '--registry', registry()],
    });
    if (!result.ok) throw new Error(result.output.trim().split('\n').at(-1) || 'npm install failed');
    const next = path.join(stage, process.platform === 'win32' ? '' : 'lib', 'node_modules', PACKAGE);
    check(next);
    swapFolder(next, dir, () => check(dir));
    return { ok: true, line: `telepathy CLI: ${current ?? 'unknown'} → ${latest}` };
  } catch (err) {
    return { ok: false, line: `telepathy CLI: update failed (${errorText(err)})` };
  } finally { if (stage) fs.rmSync(stage, { recursive: true, force: true }); }
}
