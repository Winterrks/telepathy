import path from 'node:path';
import { peerDir, readJson } from './paths.ts';

/** What telepathy's MOSS plugin keeps beside a bot's or session's peer, for as long as it lives on this device. */
export interface MossRecord {
  /** A session's title in MOSS, which also reaches it. A bot has none: its name is its address. */
  title?: string;
  /** Why a bot can't be woken now, as a sender reads it. */
  asleep?: string;
}

export const mossRecordFile = (id: string) => path.join(peerDir(id), 'moss.json');
export const mossRecord = (id: string): MossRecord | undefined => readJson<MossRecord>(mossRecordFile(id));
