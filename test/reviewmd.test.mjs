// A branch comparison as Markdown (renderer/app/reviewmd.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mdText, mdCode, mdFence, comparisonMd, fileNameOf } from '../renderer/app/reviewmd.js';

const result = { from: 'a'.repeat(40), to: 'b'.repeat(40), split: 'a'.repeat(40), behind: 2, more: false,
  commits: [{ hash: 'c'.repeat(40), subject: 'Use <b> & *stars* | `ticks`', author: 'Dana Reed', date: '2026-12-22T01:00:00+01:00' }],
  files: [{ status: 'M', path: 'a|b.md', added: 1200, removed: 1 }, { status: 'R', from: 'old.txt', path: 'new.txt', added: 0, removed: 0 }, { status: 'A', path: 'logo.png', added: null, removed: null }, { status: 'M', path: 'big.txt', added: 1, removed: 0 }] };
const patches = [{ text: 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+```js\n', truncated: true }, { text: 'diff --git a/old.txt b/new.txt\nrename from old.txt\n' }, { text: 'diff --git a/l b/l\nBinary files /dev/null and b/l differ\n' }, { left: true }];
const make = (more = {}) => comparisonMd({ a: { name: 'main', clone: '' }, b: { name: 'fix/totals', clone: 'shop-two' }, repo: 'shop', since: true, spaces: true, result, patches, at: new Date(2026, 11, 22, 1, 5), ...more });

test('the whole document', () => {
  const md = make();
  for (const part of ['# Changes from main to fix/totals\n', '- **From:** `main`\n', '- **To:** `fix/totals` in shop-two at `bbbbbbb`', 'since the two split at `aaaaaaa`', '4 files, 1,201 lines added, 1 line removed', '1 commit ahead, 2 behind', '2026-12-22 01:05',
    '| Changed | `a\\|b.md` | 1,200 | 1 |', '| Renamed | `old.txt` → `new.txt` | 0 | 0 |', '| Added | `logo.png` |  |  |',
    '- `ccccccc` Use \\<b\\> \\& \\*stars\\* \\| \\`ticks\\` (Dana Reed, 2026-12-22)',
    '````diff\n@@ -1 +1 @@\n-old\n+```js\n````', 'The rest of this file\'s diff is left out', 'Renamed from `old.txt`.\n\nNo lines changed.', 'A binary file', 'would become too large']) assert.ok(md.includes(part), part);
  assert.ok(!md.includes('diff --git'));
});

test('without diffs, everything that differs, nothing that differs', () => {
  assert.ok(!make({ patches: null }).includes('## Diffs'));
  const md = make({ since: false, spaces: false });
  assert.ok(md.includes('everything that differs, without changes in spaces')); assert.ok(md.includes('- **From:** `main` at `aaaaaaa`'));
  const none = make({ result: { ...result, files: [], commits: [] }, patches: null });
  assert.ok(none.includes('No files differ.') && none.includes('## Commits\n\nNone.'));
});

test('text, code and file names that could break out', () => {
  assert.equal(mdText('a\n# b'), 'a \\# b');
  assert.equal(mdCode('a`b'), '``a`b``'); assert.equal(mdCode('`a'), '`` `a ``');
  assert.ok(mdFence('x ```` y').startsWith('`````\n'));
  assert.equal(fileNameOf('main', 'fix/a:b*'), 'main-to-fix-a-b.md'); assert.equal(fileNameOf('../x', 'é'), 'x-to-é.md');
});
