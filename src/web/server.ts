import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { envDurationMs, readJson, writeJsonAtomic } from '../core/paths.ts';
import { VERSION } from '../core/version.ts';
import { procStart } from '../core/proc.ts';
import { listSessions, sendCommand, viewSession } from '../bridge/console.ts';
import { hasWebOwners } from './runtime.ts';
import { origin, pauseWeb, takeOverWeb, webFile, webPaused, type WebHost } from './launch.ts';

type Assets = Record<string, [string, string]>;
declare const __TELEPATHY_WEB__: Assets;

/** The published CLI and plugin contain all assets. The source checkout can also run directly. */
async function assets(): Promise<Assets> {
  if (typeof __TELEPATHY_WEB__ !== 'undefined') return __TELEPATHY_WEB__;
  const here = path.dirname(fileURLToPath(import.meta.url));
  const read = (file: string) => fs.readFileSync(path.join(here, file), 'utf8');
  const esbuild = 'esbuild';
  const { build } = await import(esbuild);
  const app = await build({ entryPoints: [path.join(here, 'client.ts')], bundle: true, write: false, target: 'es2022' });
  return {
    '/': ['text/html', read('index.html')],
    '/style.css': ['text/css', read('style.css')],
    '/client.js': ['text/javascript', app.outputFiles[0].text],
    '/logo.svg': ['image/svg+xml', read('logo.svg')],
  };
}

async function bodyOf(req: http.IncomingMessage) {
  const buffers: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 640_000) throw new Error('Request too large.');
    buffers.push(chunk);
  }
  const value = JSON.parse(Buffer.concat(buffers).toString('utf8'));
  if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('Invalid request.');
  return value;
}

export async function serveWeb(): Promise<void> {
  const files = await assets();
  const previous = await takeOverWeb();
  const host: WebHost = {
    pid: process.pid, procStart: procStart(process.pid), version: VERSION, tracksOwners: true,
    port: previous?.port ?? 0, key: previous?.key ?? crypto.randomBytes(32).toString('hex'),
  };
  let used = Date.now();
  let active = 0;
  const server = http.createServer({ requestTimeout: 15_000, headersTimeout: 8000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'");
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    const json = (code: number, data: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    };
    if (req.headers.host !== `127.0.0.1:${host.port}` || (req.headers.origin && req.headers.origin !== origin(host))) {
      return json(403, { error: 'Local requests only.' });
    }
    const route = req.url ?? '';
    if (req.method === 'GET') {
      const file = /^\/session\/[0-9a-f]{32}(?:(?:%40|@)[0-9a-f]{16})?$/.test(route) ? '/' : route;
      if (!Object.hasOwn(files, file)) return json(404, { error: 'Not found.' });
      const [type, contents] = files[file];
      res.writeHead(200, { 'content-type': type + '; charset=utf-8' });
      res.end(contents);
      return;
    }
    if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json' ||
        req.headers.authorization !== `Bearer ${host.key}` ||
        (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) {
      return json(403, { error: 'Open Telepathy again from the CLI to connect.' });
    }
    used = Date.now();
    active++;
    try {
      const input = await bodyOf(req);
      switch (route) {
        case '/api/ping': return json(200, { ok: true });
        case '/api/list': return json(200, await listSessions());
        case '/api/view': return json(200, await viewSession(input.id, { before: input.before, after: input.after }));
        case '/api/send':
        case '/api/model': {
          const result = await sendCommand(input.id, route === '/api/send'
            ? { op: 'send', message: input.message }
            : { op: 'model', model: input.model, effort: input.effort });
          return json(result.ok ? 200 : 400, result);
        }
        case '/api/handoff':
        case '/api/stop':
          if (route === '/api/stop') pauseWeb();
          json(200, { ok: true });
          shutdown();
          return;
        default: return json(404, { error: 'Not found.' });
      }
    } catch (e) {
      json(400, { error: e instanceof SyntaxError ? 'Malformed request.' : (e as Error).message });
    } finally { active--; }
  });
  const shutdown = () => {
    if (readJson<WebHost>(webFile())?.pid === host.pid) fs.rmSync(webFile(), { force: true });
    server.close();
    server.closeIdleConnections();
  };
  server.listen(host.port, '127.0.0.1', () => {
    const address = server.address();
    if (!address || typeof address === 'string' || webPaused()) return shutdown();
    host.port = address.port;
    writeJsonAtomic(webFile(), host);
    const idle = envDurationMs('TELEPATHY_WEB_IDLE_MS', 30 * 60_000);
    setInterval(() => {
      // Browser inactivity only counts while there is no Telepathy process to keep the service up.
      const current = readJson<WebHost>(webFile());
      if (current && (current.pid !== host.pid || current.key !== host.key)) return shutdown();
      if (active || hasWebOwners()) used = Date.now();
      else if (Date.now() - used >= idle) shutdown();
    }, Math.min(idle, 30_000)).unref();
  });
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
