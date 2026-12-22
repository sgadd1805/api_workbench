// A set of changes written out as Markdown: a branch comparison's file, commit and diff sections (actions/branches.js).
// Everything that comes from a repository is escaped or fenced, so a file name or commit can't break the document.
const STATUS = { A: 'Added', M: 'Changed', D: 'Deleted', R: 'Renamed', C: 'Copied', T: 'Type changed' };
export const plural = (n, what) => `${n.toLocaleString('en-US')} ${what}${n === 1 ? '' : 's'}`;

// The longest run of backticks in text, for a fence or code span that text can't close.
const ticksIn = (text) => Math.max(0, ...(text.match(/`+/g) || []).map((x) => x.length));
export const mdText = (s) => String(s).replace(/\s+/g, ' ').trim().replace(/[\\`*_[\]<>|#~&]/g, '\\$&');
export function mdCode(s, { cell = false } = {}) {
  const text = String(s).replace(/\s*[\r\n]+\s*/g, ' '), fence = '`'.repeat(ticksIn(text) + 1), pad = /^`|`$/.test(text) ? ' ' : '';
  const span = `${fence}${pad}${text}${pad}${fence}`;
  return cell ? span.replace(/\|/g, '\\|') : span; // tables split at a bar even inside code
}
export function mdFence(text, lang = '') {
  const fence = '`'.repeat(Math.max(3, ticksIn(text) + 1));
  return `${fence}${lang}\n${text.replace(/\n$/, '')}\n${fence}`;
}

const count = (n) => (n == null ? '' : n.toLocaleString('en-US'));
export function filesTable(files) {
  if (!files.length) return 'No files differ.';
  return ['| Status | File | Added | Removed |', '|---|---|---:|---:|',
    ...files.map((f) => `| ${STATUS[f.status] || f.status} | ${f.from ? `${mdCode(f.from, { cell: true })} → ` : ''}${mdCode(f.path, { cell: true })} | ${count(f.added)} | ${count(f.removed)} |`)].join('\n');
}
export function commitList(commits, more = false) {
  if (!commits.length) return 'None.';
  return commits.map((c) => `- ${mdCode(c.hash.slice(0, 7))} ${mdText(c.subject)} (${mdText(c.author)}, ${c.date.slice(0, 10)})`).join('\n') + (more ? '\n- Older commits are left out.' : '');
}

// One section per file. patches: [{ text, truncated, left }], in the files' order (main/gitcompare.js comparePatches).
export function diffSections(files, patches) {
  return files.map((f, i) => {
    const p = patches[i] || { left: true }, at = p.left ? -1 : p.text.search(/^@@ /m);
    const body = p.left ? p.why || 'Left out: this document would become too large.'
      : at >= 0 ? mdFence(p.text.slice(at), 'diff') + (p.truncated ? '\n\nThe rest of this file\'s diff is left out: it is too large.' : '')
        : /^(Binary files |GIT binary patch)/m.test(p.text) ? 'A binary file: there is no text to compare.' : 'No lines changed.';
    return `### ${mdCode(f.path)}\n\n${f.from ? `Renamed from ${mdCode(f.from)}.\n\n` : ''}${body}`;
  }).join('\n\n');
}

// c: { a, b: { name, clone ('' = the repository itself) }, repo, since, spaces, result (compareBranches), patches | null, at: Date }
export function comparisonMd({ a, b, repo, since, spaces, result: r, patches, at }) {
  const side = (s, hash) => `${mdCode(s.name)}${s.clone ? ` in ${mdText(s.clone)}` : ''}${hash ? ` at ${mdCode(hash.slice(0, 7))}` : ''}`;
  const sum = (k) => r.files.reduce((n, f) => n + (f[k] || 0), 0), split = since && r.split;
  const pad = (n) => String(n).padStart(2, '0');
  return `${[
    `# Changes from ${mdText(a.name)} to ${mdText(b.name)}`,
    [`- **Repository:** ${mdText(repo)}`, `- **From:** ${side(a, split ? '' : r.from)}`, `- **To:** ${side(b, r.to)}`,
      `- **Compared:** ${split ? `what changed since the two split at ${mdCode(r.split.slice(0, 7))}` : 'everything that differs'}${spaces ? '' : ', without changes in spaces'}`,
      `- **Size:** ${plural(r.files.length, 'file')}, ${plural(sum('added'), 'line')} added, ${plural(sum('removed'), 'line')} removed`,
      `- **Commits:** ${plural(r.commits.length, 'commit')}${r.more ? ' or more' : ''} ahead, ${r.behind.toLocaleString('en-US')} behind`,
      `- **Saved:** ${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`].join('\n'),
    '## Files', filesTable(r.files), '## Commits', commitList(r.commits, r.more),
    ...(patches && r.files.length ? ['## Diffs', diffSections(r.files, patches)] : []),
  ].join('\n\n')}\n`;
}

// Names that are safe as a file name on every system.
export const fileNameOf = (...names) => `${names.map((n) => n.replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[-.]+|[-.]+$/g, '')).join('-to-').slice(0, 120)}.md`;
