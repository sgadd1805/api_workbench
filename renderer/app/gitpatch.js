// Reads one file's git patch, and builds the smaller patch that stages, unstages or discards some of its lines
// (main/gitrepo.js applyPatch).

// → { header: [lines before the first hunk], kind: 'new' | 'deleted' | 'changed', renamed, binary, hunks }
// Hunk: { head: '@@ … @@ …', lines: [{ type: 'same' | 'add' | 'del', text, a, b, noEol? }] }; a / b are line numbers.
export function parsePatch(text) {
  const all = String(text || '').split('\n');
  if (all.at(-1) === '') all.pop();
  const first = all.findIndex((l) => l.startsWith('@@ '));
  const header = first === -1 ? all : all.slice(0, first);
  const has = (re) => header.some((l) => re.test(l));
  const patch = { header, kind: has(/^new file mode /) ? 'new' : has(/^deleted file mode /) ? 'deleted' : 'changed', renamed: has(/^(rename|copy) from /), binary: has(/^(Binary files |GIT binary patch)/), hunks: [] };
  let hunk = null, a = 0, b = 0;
  for (const l of first === -1 ? [] : all.slice(first)) {
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
    if (m) { a = +m[1]; b = +m[2]; hunk = { head: l, lines: [] }; patch.hunks.push(hunk); continue; }
    if (l[0] === '\\') { if (hunk.lines.length) hunk.lines.at(-1).noEol = true; continue; }
    if (l[0] === '+') hunk.lines.push({ type: 'add', text: l.slice(1), a: null, b: b++ });
    else if (l[0] === '-') hunk.lines.push({ type: 'del', text: l.slice(1), a: a++, b: null });
    else hunk.lines.push({ type: 'same', text: l.slice(1), a: a++, b: b++ });
  }
  return patch;
}

const SIGN = { same: ' ', add: '+', del: '-' };

// The patch for one hunk, or for only the lines of it in `picked` (a Set of line indexes).
// reverse: it will be applied backwards (unstage, discard), so lines left out must already be as the new side has them.
export function buildPatch(patch, hunkIndex, { picked = null, reverse = false } = {}) {
  const hunk = patch.hunks[hunkIndex];
  const chosen = (i) => !picked || picked.has(i);
  const kept = hunk.lines.flatMap((l, i) => {
    if (l.type === 'same' || chosen(i)) return [l];
    return l.type === (reverse ? 'add' : 'del') ? [{ ...l, type: 'same' }] : [];
  });
  const whole = patch.hunks.length === 1 && kept.length === hunk.lines.length && kept.every((l, i) => l.type === hunk.lines[i].type);
  // Creating and deleting headers hold only if the file really is (still) absent on the side applied to.
  const absent = patch.kind === (reverse ? 'deleted' : 'new');
  let header = patch.header;
  if (!whole && !absent) {
    const minus = header.find((l) => l.startsWith('--- ')), plus = header.find((l) => l.startsWith('+++ '));
    const old = minus !== '--- /dev/null' ? minus : plus.replace(/^\+\+\+ ("?)b\//, '--- $1a/');
    const now = plus !== '+++ /dev/null' ? plus : minus.replace(/^--- ("?)a\//, '+++ $1b/');
    header = [old, now];
  }
  const start = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(hunk.head);
  const count = (skip) => kept.filter((l) => l.type !== skip).length;
  // An empty side starts at line 0 in a patch; one that is no longer empty starts at 1.
  const at = (n, len) => (len && n === 0 ? 1 : n);
  const oldLen = count('add'), newLen = count('del');
  return [...header, `@@ -${at(+start[1], oldLen)},${oldLen} +${at(+start[2], newLen)},${newLen} @@`,
    ...kept.flatMap((l) => [SIGN[l.type] + l.text, ...(l.noEol ? ['\\ No newline at end of file'] : [])])].join('\n') + '\n';
}
