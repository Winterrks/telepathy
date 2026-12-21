export type TranscriptBlock =
  | { kind: 'message'; author: string; time: string; text: string }
  | { kind: 'activity'; count: number; text: string; partial: boolean }
  | { kind: 'event'; text: string };

const header = /^## (.{1,200}) · (\d{1,2}:\d\d[^\n]*)$/;
const event = /^(?:# .+ agent: |# Resumed by a message |Started by |— (?:turn ended|stopped|not resumed)|> (?:Reported to |Not delivered|Settings change|Applied |Sending that result|Its task in |The adapter did not accept))/;
const silent = /^(?:— turn ended: end_turn|# .+ agent: |Started by |# Resumed by a message |> Reported to )/;

/**
 * The host starts a new timestamped section whenever it returns to speech. A tool title can
 * contain a whole script, blank lines, or even another list. Keep the entire section together.
 * A backwards page can start halfway through one. Keep that fragment expandable until the
 * previous page supplies its real header. Raw view and downloads use the untouched source.
 */
export function transcriptBlocks(text: string, partial = false): TranscriptBlock[] {
  const blocks: TranscriptBlock[] = [];
  let author = '', time = '', lines: string[] = [], count = 0, activity = partial;
  let fence = '';
  function flush() {
    const body = lines.join('\n').trim();
    if (body) blocks.push(activity
      ? { kind: 'activity', count, text: body, partial }
      : { kind: 'message', author, time, text: body });
    lines = [];
    count = 0;
    partial = activity = false;
    fence = '';
  }
  for (const line of text.split(/\r?\n/)) {
    const title = header.exec(line);
    if (title) {
      flush();
      [, author, time] = title;
      continue;
    }
    const marker = !activity && /^ {0,3}(\x60{3,}|~{3,})/.exec(line)?.[1];
    if (marker || fence) {
      if (!fence) fence = marker || '';
      else if (marker && marker.startsWith(fence)) fence = '';
      lines.push(line);
      continue;
    }
    if (event.test(line)) {
      flush();
      author = time = '';
      if (!silent.test(line)) blocks.push({ kind: 'event', text: line.replace(/^[>#] /, '') });
      continue;
    }
    if (line.startsWith('- permission requested:')) {
      flush();
      blocks.push({ kind: 'event', text: 'Permission requested' });
      activity = true;
    }
    const call = line.startsWith('- tool:');
    if (call || /^  - .+: (?:completed|failed)$/.test(line) ||
        /^- (?:reviewing|allowed without asking):/.test(line)) {
      if (!activity) flush();
      activity = true;
      if (call) count++;
    }
    lines.push(line);
  }
  flush();
  return blocks;
}
