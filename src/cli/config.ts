import { autoUpdateEnabled, setAutoUpdate } from '../auto-update.ts';
import path from 'node:path';
import { cleanupDays } from '../history/maintenance.ts';
import { organizeHistory } from '../history/native.ts';
import { readJson, writeJsonAtomic, stateDir } from '../core/paths.ts';

/** `telepathy config` and `telepathy config auto-update on|off`. */
export function configCommand(args: string[]): number {
  const [key, value] = args;
  if (!key) {
    console.log(`state: ${stateDir()}`);
    console.log(`auto-update: ${autoUpdateEnabled() ? 'on' : 'off'}`);
    console.log(`organize-history: ${organizeHistory() ? 'on' : 'off'}`);
    console.log(`cleanup-days: ${cleanupDays() ?? 'off'}`);
    console.log('Disable with `telepathy config auto-update off` or TELEPATHY_AUTO_UPDATE=0.');
    return 0;
  }
  if (key === 'cleanup-days') {
    const days = value === 'off' ? null : Number(value);
    if (args.length !== 2 || (days !== null && (!Number.isSafeInteger(days) || days < 1 || days > 36500))) {
      console.error('Usage: telepathy config cleanup-days <days|off>');
      return 1;
    }
    const file = path.join(stateDir(), 'config.json');
    writeJsonAtomic(file, { ...readJson<Record<string, unknown>>(file), cleanupDays: days });
    console.log(`cleanup-days: ${days ?? 'off'}`);
    return 0;
  }
  if (key === 'organize-history') {
    if (!['on', 'off'].includes(value) || args.length !== 2) {
      console.error('Usage: telepathy config organize-history on|off');
      return 1;
    }
    const file = path.join(stateDir(), 'config.json');
    writeJsonAtomic(file, { ...readJson<Record<string, unknown>>(file), organizeHistory: value === 'on' });
    console.log(`organize-history: ${organizeHistory() ? 'on' : 'off'}`);
    return 0;
  }
  if (key !== 'auto-update') {
    console.error(`Unknown setting ${JSON.stringify(key)}. Known: auto-update, organize-history, cleanup-days.`);
    return 1;
  }
  if (value !== 'on' && value !== 'off') {
    console.error('Usage: telepathy config auto-update on|off');
    return 1;
  }
  setAutoUpdate(value === 'on');
  console.log(`auto-update: ${value}`);
  return 0;
}
