#!/usr/bin/env node
// Stands in for the `codex` CLI in tests: records each invocation as one JSON line in $FAKE_CODEX_LOG.
// `queue` keeps the queued ids in $FAKE_CODEX_LOG.queue.json; `app-server` answers thread/queue/delete from it.
import fs from 'node:fs';
import readline from 'node:readline';

const argv = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_CODEX_LOG, JSON.stringify({ argv, codexHome: process.env.CODEX_HOME ?? null }) + '\n');
if (process.env.FAKE_CODEX_FAIL === '1') {
  process.stderr.write('Error: thread not found\n');
  process.exit(1);
}

const queueFile = `${process.env.FAKE_CODEX_LOG}.queue.json`;
const readQueue = () => (fs.existsSync(queueFile) ? JSON.parse(fs.readFileSync(queueFile, 'utf8')) : []);

if (argv[0] === 'app-server' && argv[1] === 'proxy') {
  // The shared background server, reached over WebSocket. FAKE_CODEX_STEER: `land` writes a steered message into
  // the thread's rollout, `drop` accepts it and writes nothing, `notfound` is a session run without the daemon.
  // Unset: no daemon is running.
  const mode = process.env.FAKE_CODEX_STEER;
  if (!mode) {
    process.stderr.write('Error: the app-server daemon is not running\n');
    process.exit(1);
  }
  const findRollout = (dir, threadId) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        const found = findRollout(file, threadId);
        if (found) return found;
      } else if (entry.name.endsWith(`-${threadId}.jsonl`)) return file;
    }
    return undefined;
  };
  const frame = (text) => {
    const payload = Buffer.from(text);
    const header = payload.length < 126 ? Buffer.from([0x81, payload.length]) : Buffer.from([0x81, 126, payload.length >> 8, payload.length & 0xff]);
    return Buffer.concat([header, payload]);
  };
  const reply = (id, body) => process.stdout.write(frame(JSON.stringify({ jsonrpc: '2.0', id, ...body })));
  let buf = Buffer.alloc(0);
  let upgraded = false;
  process.stdin.on('data', (data) => {
    buf = Buffer.concat([buf, data]);
    if (!upgraded) {
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      buf = buf.subarray(end + 4);
      upgraded = true;
      process.stdout.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    }
    while (buf.length >= 6) {
      let len = buf[1] & 0x7f;
      let offset = 2;
      if (len === 126) {
        len = buf.readUInt16BE(2);
        offset = 4;
      }
      if (buf.length < offset + 4 + len) return;
      const mask = buf.subarray(offset, offset + 4);
      const payload = Buffer.from(buf.subarray(offset + 4, offset + 4 + len).map((b, i) => b ^ mask[i % 4]));
      buf = buf.subarray(offset + 4 + len);
      const msg = JSON.parse(payload.toString());
      fs.appendFileSync(process.env.FAKE_CODEX_LOG, JSON.stringify({ argv: ['app-server', 'proxy'], method: msg.method, params: msg.params }) + '\n');
      if (msg.method === 'initialize') reply(msg.id, { result: { userAgent: 'fake' } });
      if (msg.method === 'turn/steer') {
        if (mode === 'notfound') {
          reply(msg.id, { error: { code: -32600, message: `thread not found: ${msg.params.threadId}` } });
          continue;
        }
        if (mode === 'land') {
          const file = findRollout(`${process.env.CODEX_HOME}/sessions`, msg.params.threadId);
          const text = msg.params.input.map((item) => item.text).join('\n');
          fs.appendFileSync(file, JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } }) + '\n');
        }
        reply(msg.id, { result: { turnId: msg.params.expectedTurnId } });
      }
    }
  });
} else if (argv[0] === 'app-server') {
  readline.createInterface({ input: process.stdin }).on('line', (line) => {
    const msg = JSON.parse(line);
    const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\n');
    if (msg.method === 'initialize') reply({ userAgent: 'fake' });
    if (msg.method === 'thread/queue/delete') {
      const queue = readQueue();
      const deleted = queue.includes(msg.params.queuedSubmissionId);
      fs.writeFileSync(queueFile, JSON.stringify(queue.filter((id) => id !== msg.params.queuedSubmissionId)));
      reply({ deleted });
    }
  });
} else {
  const id = `q-${readQueue().length}-${process.pid}`;
  fs.writeFileSync(queueFile, JSON.stringify([...readQueue(), id]));
  process.stdout.write(`Queued message ${id} for thread fake.\n`);
}
