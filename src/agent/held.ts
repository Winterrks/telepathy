import fs from 'node:fs';
import path from 'node:path';
import type { Message } from '../core/messages.ts';
import { ensureDir, readJson, writeJsonAtomic } from '../core/paths.ts';

/**
 * What an agent has for a parent on another device, oldest first: its reports, its permission requests, and what
 * it sent the parent with send_message while that device could not be reached. The agent's host sends them and
 * keeps each one until it is delivered, so a lost connection delays them and loses none (src/agent/host.ts).
 */
export interface HeldItem {
  body: string;
  kind?: Message['kind'];
  at: string;
}

const heldDir = (dir: string) => path.join(dir, 'held');
const ITEM = /^\d+-\d+-\d+\.json$/;

let count = 0;

/** Adds an item to the end and returns its file. The agent's own MCP server adds here too, hence the pid. */
export function hold(dir: string, body: string, kind?: Message['kind']): string {
  ensureDir(heldDir(dir));
  const name = `${String(Date.now()).padStart(14, '0')}-${String(++count).padStart(6, '0')}-${process.pid}.json`;
  const file = path.join(heldDir(dir), name);
  writeJsonAtomic(file, { body, ...(kind ? { kind } : {}), at: new Date().toISOString() } satisfies HeldItem);
  return file;
}

export function heldItems(dir: string): string[] {
  try {
    return fs.readdirSync(heldDir(dir)).filter((name) => ITEM.test(name)).sort().map((name) => path.join(heldDir(dir), name));
  } catch {
    return [];
  }
}

export const readHeld = (file: string) => readJson<HeldItem>(file);
export const dropHeld = (file: string) => fs.rmSync(file, { force: true });
