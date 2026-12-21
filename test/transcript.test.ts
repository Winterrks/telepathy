import assert from 'node:assert/strict';
import { test } from 'node:test';
import { transcriptBlocks } from '../src/web/transcript.ts';

const tool = [
  "- tool: cd repo && python3 - <<'PY'",
  'from pathlib import Path',
  '',
  "p = Path('file.ts')",
  'p.write_text(text)',
  'PY',
  'git diff --check (in_progress)',
  '  - exec-456: completed',
  '',
  '- tool: Guardian Review (in_progress)',
  '  - guardian_assessment:123: completed',
].join('\n');

test('existing multiline commands and tool IDs never become chat replies, even while streaming', () => {
  const opening = '## Codex · 5:00:49 pm\n\nChecking Windows.';
  const input = opening + '\n\n' + tool;
  const report = '\n\n## Codex · 5:15:38 pm\n\nPushed a fix.';
  for (const text of [input.slice(0, -70), input, input + report]) {
    const blocks = transcriptBlocks(text);
    assert.equal(blocks[0].text, 'Checking Windows.');
    assert.equal(blocks[1].kind, 'activity');
    assert.ok(blocks[1].text.includes('p.write_text(text)'));
    assert.equal(blocks.length, text.endsWith(report) ? 3 : 2);
  }
  const blocks = transcriptBlocks(input + report);
  assert.deepEqual(blocks[1], { kind: 'activity', count: 2, text: tool, partial: false });
  assert.equal(blocks[2].text, 'Pushed a fix.');
});

test('paging through a tool keeps the clipped content accessible and preserves the next author', () => {
  const blocks = transcriptBlocks(tool.slice(60) + '\n\n## You · 17:12:34\n\nAny news?', true);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].kind, 'activity');
  assert.equal(blocks[0].partial, true);
  assert.deepEqual(blocks[1], { kind: 'message', author: 'You', time: '17:12:34', text: 'Any news?' });
});

test('prose and fenced code stay visible while permission commands stay in activity', () => {
  const message = 'Try this:\n```sh\n- tool: example\n```';
  const blocks = transcriptBlocks('## Codex · 12:00\n' + message + '\n\n- permission requested: shell\n  - command: foo\nbar\n\n— turn ended: end_turn');
  assert.deepEqual(blocks.map((b) => b.kind), ['message', 'event', 'activity']);
  assert.equal(blocks[0].text, message);
  assert.ok(blocks[2].text.includes('foo\nbar'));
});
