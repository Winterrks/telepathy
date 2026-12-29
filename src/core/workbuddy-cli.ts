import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inTestSandbox } from './sandbox-launch.ts';

/**
 * WorkBuddy installs no command. The app carries CodeBuddy's CLI, and run with the app's config folder that CLI
 * manages the app's plugins. The international and the mainland app can both be on one Mac.
 */
export interface WorkbuddyApp {
  /** The CLI inside the app. */
  cli: string;
  configDir: string;
}

const APPS = [
  { name: 'WorkBuddy AI.app', dir: '.workbuddy-ai' },
  { name: 'WorkBuddy.app', dir: '.workbuddy' },
];

/** A test sandbox names its own folder and never finds the machine's real apps. */
const appRoots = () =>
  inTestSandbox()
    ? [process.env.TELEPATHY_WORKBUDDY_APPS ?? ''].filter(Boolean)
    : ['/Applications', path.join(os.homedir(), 'Applications')];

export function workbuddyApps(roots = appRoots()): WorkbuddyApp[] {
  return APPS.flatMap(({ name, dir }) => {
    const cli = roots
      .map((root) => path.join(root, name, 'Contents', 'Resources', 'app.asar.unpacked', 'cli', 'bin', 'codebuddy'))
      .find((file) => fs.existsSync(file));
    return cli ? [{ cli, configDir: path.join(os.homedir(), dir) }] : [];
  });
}

export interface WorkbuddyStep {
  cmd: string;
  args: string[];
  env: Record<string, string>;
}

export const workbuddyStep = (app: WorkbuddyApp, args: string[]): WorkbuddyStep => ({
  cmd: app.cli,
  args,
  env: { CODEBUDDY_FORCE_LITE_WB_BUNDLE: '1', CODEBUDDY_CONFIG_DIR: app.configDir },
});

/** The app whose config folder holds this plugin copy. */
export const workbuddyAppOf = (pluginDir: string, apps = workbuddyApps()): WorkbuddyApp | undefined =>
  apps.find((app) => path.resolve(pluginDir).startsWith(app.configDir + path.sep));

/** The CLI exits 0 on some failures and says so in its output. */
export const buddyFailed = (output: string): boolean => /✘|Authentication required|is not installed|not found|^\s*(Error|Failed)\b/m.test(output);

/** The app loads a plugin's tools when it starts, and its hooks with the next task. */
export const RESTART_WORKBUDDY = "Quit and reopen WorkBuddy once: it loads telepathy's tools when it starts.";
