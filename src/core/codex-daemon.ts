import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { VERSION } from './version.ts';

/**
 * JSON-RPC with Codex's shared background server: the app-server daemon a terminal `codex` runs its sessions in.
 * `codex app-server proxy` connects stdio to the daemon's control socket, which speaks WebSocket, so this sends the
 * upgrade and then one masked text frame per message. What it changes there (a steer, a config write that reloads)
 * reaches the sessions that daemon is running, which a separate `codex app-server` process never does.
 */
export interface DaemonRpc {
  request(method: string, params?: unknown): Promise<unknown>;
  notify(method: string, params?: unknown): void;
}

/** One masked WebSocket text frame, as a client sends it. */
function clientFrame(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  const mask = crypto.randomBytes(4);
  let header: Buffer;
  if (payload.length < 126) {
    header = Buffer.from([0x81, 0x80 | payload.length]);
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  const masked = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i % 4];
  return Buffer.concat([header, mask, masked]);
}

/**
 * Runs `fn` against the daemon and closes the connection after. Rejects when there is no daemon (the proxy exits),
 * when it refuses the connection, or after `timeoutMs`; an ENOENT error means `bin` is not installed.
 */
export function withCodexDaemon<T>(bin: string, env: NodeJS.ProcessEnv, timeoutMs: number, fn: (rpc: DaemonRpc) => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const child = spawn(bin, ['app-server', 'proxy'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    child.stdin.on('error', () => {}); // the proxy may exit before it reads
    let stderr = '';
    let settled = false;
    let nextId = 0;
    const pending = new Map<number, { resolve: (value: unknown) => void; reject: (err: Error) => void }>();
    const finish = (err: Error | undefined, value?: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const waiter of pending.values()) waiter.reject(err ?? new Error('closed'));
      pending.clear();
      child.kill();
      if (err) reject(err);
      else resolve(value as T);
    };
    const timer = setTimeout(() => finish(new Error("Codex's background server did not answer")), timeoutMs);
    child.on('error', (err) => finish(err));
    child.on('exit', () => finish(new Error(stderr.trim().split('\n').at(-1) || "Codex's background server is not running")));
    child.stderr.on('data', (d) => (stderr += String(d)));
    const write = (msg: object) => child.stdin.write(clientFrame(JSON.stringify({ jsonrpc: '2.0', ...msg })));
    const rpc: DaemonRpc = {
      request: (method, params) =>
        new Promise((resolveRequest, rejectRequest) => {
          const id = nextId++;
          pending.set(id, { resolve: resolveRequest, reject: rejectRequest });
          write({ id, method, ...(params === undefined ? {} : { params }) });
        }),
      notify: (method, params) => write({ method, ...(params === undefined ? {} : { params }) }),
    };
    const onMessage = (msg: { id?: unknown; result?: unknown; error?: { message?: string }; method?: unknown }) => {
      if (typeof msg.id !== 'number' || msg.method !== undefined) return; // notifications and requests to us
      const waiter = pending.get(msg.id);
      if (!waiter) return;
      pending.delete(msg.id);
      if (msg.error) waiter.reject(new Error(msg.error.message ?? 'request failed'));
      else waiter.resolve(msg.result);
    };
    let buf = Buffer.alloc(0);
    let upgraded = false;
    child.stdout.on('data', (data: Buffer) => {
      buf = Buffer.concat([buf, data]);
      if (!upgraded) {
        const end = buf.indexOf('\r\n\r\n');
        if (end < 0) return;
        const status = buf.subarray(0, end).toString('latin1').split('\r\n')[0];
        if (!/^HTTP\/1\.1 101/.test(status)) return finish(new Error(`Codex's background server refused the connection (${status})`));
        buf = buf.subarray(end + 4);
        upgraded = true;
        void (async () => {
          await rpc.request('initialize', { clientInfo: { name: 'telepathy', version: VERSION }, capabilities: { experimentalApi: true } });
          rpc.notify('initialized');
          return fn(rpc);
        })().then(
          (value) => finish(undefined, value),
          (err) => finish(err instanceof Error ? err : new Error(String(err))),
        );
      }
      while (buf.length >= 2) {
        let len = buf[1] & 0x7f;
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
        const opcode = buf[0] & 0x0f;
        const payload = buf.subarray(offset, offset + len).toString('utf8');
        buf = buf.subarray(offset + len);
        if (opcode === 0x8) return finish(new Error("Codex's background server closed the connection"));
        if (opcode !== 0x1) continue;
        try {
          onMessage(JSON.parse(payload));
        } catch {
          // not a JSON-RPC message
        }
      }
    });
    child.stdin.write(
      'GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
    );
  });
}
