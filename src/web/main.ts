import { serveWeb } from './server.ts';

serveWeb().catch(() => { process.exitCode = 1; });
