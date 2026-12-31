// Bundles each entry point (with the MCP SDK and zod inlined) into plugin/dist, so the plugin runs
// with plain `node` and no install step, and stamps the package version into both plugin manifests.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const pluginDir = path.join(root, 'plugin');
const webFile = (name) => fs.readFileSync(path.join(root, 'src', 'web', name), 'utf8');
const webApp = await build({ entryPoints: [path.join(root, 'src/web/client.ts')], bundle: true, write: false, target: 'es2022' });
const define = {
  __TELEPATHY_VERSION__: JSON.stringify(pkg.version),
  __TELEPATHY_WEB__: JSON.stringify({
    '/': ['text/html', webFile('index.html')],
    '/style.css': ['text/css', webFile('style.css')],
    '/client.js': ['text/javascript', webApp.outputFiles[0].text],
    '/logo.svg': ['image/svg+xml', webFile('logo.svg')],
  }),
};

fs.rmSync(path.join(pluginDir, 'dist'), { recursive: true, force: true });

await build({
  entryPoints: {
    // server-main starts the stdio server. server.ts itself does not, so the CLI can import it.
    server: path.join(root, 'src', 'server-main.ts'),
    hook: path.join(root, 'src', 'hook.ts'),
    monitor: path.join(root, 'src', 'monitor.ts'),
    opencode: path.join(root, 'src', 'opencode.ts'),
    web: path.join(root, 'src', 'web', 'main.ts'),
    'update-all': path.join(root, 'src', 'update-all.ts'),
    delivery: path.join(root, 'src', 'delivery.ts'),
    sidecar: path.join(root, 'src', 'sidecar.ts'),
    // The detached host start_agent spawns, next to the server so plugin installs need no CLI.
    agent: path.join(root, 'src', 'agent-main.ts'),
    // The Grok Bot host and its send/peers commands, for the same reason.
    grokbot: path.join(root, 'src', 'grokbot-main.ts'),
  },
  outdir: path.join(pluginDir, 'dist'),
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  legalComments: 'linked',
  define,
  // Swap the SDK's Ajv-based validator for its no-codegen one (see src/sdk-shims.ts).
  alias: { '@modelcontextprotocol/server/_shims': path.join(root, 'src', 'sdk-shims.ts') },
  // Some bundled CommonJS dependencies call require(); give them one in the ESM output.
  banner: { js: "import { createRequire as __umCreateRequire } from 'node:module'; const require = __umCreateRequire(import.meta.url);" },
  logLevel: 'warning',
});

// The MOSS plugin: MOSS runs both under its own Bun, from a folder it installs alone.
fs.rmSync(path.join(root, 'moss', 'dist'), { recursive: true, force: true });
await build({
  entryPoints: { host: path.join(root, 'src', 'moss', 'host.ts'), server: path.join(root, 'src', 'moss', 'server.ts') },
  outdir: path.join(root, 'moss', 'dist'),
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  legalComments: 'linked',
  define,
  alias: { '@modelcontextprotocol/server/_shims': path.join(root, 'src', 'sdk-shims.ts') },
  banner: { js: "import { createRequire as __umCreateRequire } from 'node:module'; const require = __umCreateRequire(import.meta.url);" },
  logLevel: 'warning',
});

// Every manifest that carries a version, relative to the repo root. Agents that cache installed plugins
// by version (Codex, for one) would otherwise keep serving a stale copy.
const MANIFESTS = [
  'plugin/.claude-plugin/plugin.json',
  'plugin/.codex-plugin/plugin.json',
  'plugin/.grok-plugin/plugin.json',
  'plugin/.github/plugin/plugin.json',
  'plugin/.cursor-plugin/plugin.json',
  'plugin/.devin-plugin/plugin.json',
  'plugin/.codebuddy-plugin/plugin.json',
  'qwen-extension.json',
  '.kimi-plugin/plugin.json',
  'moss/moss.json',
];

const { guideText } = await import('../src/core/guide.ts');
const write = (file, text) => {
  const target = path.join(root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (!fs.existsSync(target) || fs.readFileSync(target, 'utf8') !== text) fs.writeFileSync(target, text);
};

for (const manifest of MANIFESTS) {
  const json = JSON.parse(fs.readFileSync(path.join(root, manifest), 'utf8'));
  json.version = pkg.version;
  // Kimi Code never shows MCP server instructions, so the guide goes into its system prompt.
  if (manifest === '.kimi-plugin/plugin.json') json.systemPrompt = guideText('kimi');
  write(manifest, JSON.stringify(json, null, 2) + '\n');
}

// Guides for agents that don't show MCP server instructions, as always-on rule files.
write('plugin/AGENTS.md', guideText('devin') + '\n'); // Devin CLI loads a plugin's AGENTS.md as a rule
write('antigravity/rules/AGENTS.md', guideText('antigravity') + '\n');

// Folders that agents install on their own get their own copies: Antigravity installs antigravity/ alone,
// and Qwen Code only finds skills in skills/ at the extension root.
const copyDir = (from, to) => {
  fs.rmSync(path.join(root, to), { recursive: true, force: true });
  fs.cpSync(path.join(root, from), path.join(root, to), { recursive: true });
};
copyDir('plugin/dist', 'antigravity/dist');
fs.rmSync(path.join(root, 'antigravity/dist/opencode.mjs'), { force: true });
copyDir('plugin/skills', 'antigravity/skills');
copyDir('plugin/skills', 'skills');
copyDir('assets', 'plugin/assets');
copyDir('assets', 'moss/assets');

const cliDir = path.join(root, 'cli');
fs.rmSync(path.join(cliDir, 'dist'), { recursive: true, force: true });
await build({
  entryPoints: [path.join(root, 'src', 'cli.ts')],
  outfile: path.join(cliDir, 'dist', 'telepathy.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  legalComments: 'eof',
  define,
  alias: { '@modelcontextprotocol/server/_shims': path.join(root, 'src', 'sdk-shims.ts') },
  banner: {
    js: "#!/usr/bin/env node\nimport { createRequire as __umCreateRequire } from 'node:module'; const require = __umCreateRequire(import.meta.url);",
  },
  logLevel: 'warning',
});
fs.chmodSync(path.join(cliDir, 'dist', 'telepathy.mjs'), 0o755);
const cliPkgPath = path.join(cliDir, 'package.json');
const cliPkg = JSON.parse(fs.readFileSync(cliPkgPath, 'utf8'));
cliPkg.version = pkg.version;
fs.writeFileSync(cliPkgPath, JSON.stringify(cliPkg, null, 2) + '\n');
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(cliDir, 'LICENSE'));

console.log(`built telepathy ${pkg.version} into plugin/dist and cli/dist`);
