import { parseArgs } from 'node:util';
import { cleanupDays, maintainHistory } from '../history/maintenance.ts';

export const HISTORY_HELP = `  telepathy history organize [agent] [--harness NAME] [--apply] [--json]
  telepathy cleanup [agent] [--days 30] [--harness NAME] [--apply] [--json]
  telepathy history restore <agent> [--apply]`;

export async function historyCommand(cmd: string, args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true, options: {
      apply: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, json: { type: 'boolean' },
      harness: { type: 'string' }, days: { type: 'string' }, help: { type: 'boolean', short: 'h' },
    },
  });
  const action = cmd === 'cleanup' ? 'archive' : positionals.shift();
  if (values.help || !action) {
    console.log(HISTORY_HELP + '\nPreview by default. --apply changes only verified inactive sessions. No permanent deletion.');
    return 0;
  }
  if ((action !== 'organize' && action !== 'archive' && action !== 'restore') || positionals.length > 1 ||
      (values.days !== undefined && action !== 'archive') || (values.apply && values['dry-run'])) {
    throw new Error(HISTORY_HELP);
  }
  const apply = !!values.apply;
  const days = Number(values.days ?? cleanupDays() ?? 30);
  const rows = await maintainHistory({ action, apply, days, target: positionals[0], harness: values.harness });
  const counts = { planned: 0, changed: 0, skipped: 0, failed: 0, unchanged: 0 };
  for (const r of rows) counts[r.status]++;
  const saved = rows.reduce((sum, r) => sum + (r.saved ?? 0), 0);
  if (values.json) console.log(JSON.stringify({ apply, action, days, counts, saved, rows }, null, 2));
  else {
    for (const row of rows) {
      if (row.status === 'skipped' && !positionals.length) continue;
      console.log(`${row.status}  ${row.agent} [${row.id}]  ${row.detail}${row.bytes ? ` Logs: ${row.bytes} bytes.` : ''}`);
    }
    console.log(`${apply ? 'Applied' : 'Preview'} · ${counts.planned} planned · ${counts.changed} changed · ${counts.unchanged} unchanged · ${counts.skipped} skipped · ${counts.failed} failed`);
    if (saved) console.log(`Saved ${saved} bytes by compressing local logs.`);
    if (!apply) console.log('Use --apply to make these changes. No conversations will be deleted.');
  }
  return counts.failed ? 1 : 0;
}
