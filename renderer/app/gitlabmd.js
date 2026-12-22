// A merge request as a Markdown document (actions/gitlab.js): what it says, its commits and files, and if wanted the diffs and the discussion.
import { mdText, mdCode, plural, filesTable, commitList, diffSections } from './reviewmd.js';
import { canMerge, statusWord, withUploads } from './gitlab.js';

// Someone's own Markdown inside this document: its headings go below ours, and links and pictures get their full address. Code stays as it is.
export function within(text, { site, under = 3 } = {}) {
  let fence = '';
  return (site ? withUploads(text, site) : String(text || '')).replace(/\r\n?/g, '\n').split('\n').map((line) => {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (m) { if (!fence) fence = m[1]; else if (m[1][0] === fence[0] && m[1].length >= fence.length && !line.slice(m[0].length).trim()) fence = ''; return line; }
    if (fence) return line;
    return line.replace(/^( {0,3})(#{1,6})(?=\s|$)/, (_all, sp, h) => sp + '#'.repeat(Math.min(6, h.length + under - 1)))
      .replace(/(\]\()(<?)(\/[^)\s>]*)/g, (all, a, b, path) => { if (!site) return all; try { return a + b + new URL(path, site).href; } catch { return all; } });
  }).join('\n').trim() + (fence ? `\n${fence}` : ''); // one left open would swallow the rest
}
const quoted = (text) => text.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n');
const pad = (n) => String(n).padStart(2, '0');
const stamp = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
const day = (iso) => (iso ? stamp(new Date(iso)) : '');
const who = (p) => (p ? `${mdText(p.name)}${p.user && p.user !== p.name ? ` (${mdCode(`@${p.user}`)})` : ''}` : 'someone');

function threadMd(notes, site) {
  const [first] = notes, open = notes.some((n) => n.resolvable && !n.resolved), about = first.file ? ` on ${mdCode(`${first.file}${first.line ? `:${first.line}` : ''}`)}` : '';
  const state = notes.some((n) => n.resolvable) ? (open ? ', open' : ', resolved') : '';
  return `### ${mdText(first.author?.name || 'Someone')}${about}${state}\n\n${notes.map((n) => `**${mdText(n.author?.name || 'Someone')}**, ${day(n.at)}\n\n${quoted(within(n.body, { site, under: 4 }))}`).join('\n\n')}`;
}

// c: { item, project, commits: { commits, more }, files: { files, more }, talk: { threads, more } | null, diffs: whether to write them, at: Date }
export function mergeRequestMd({ item: m, project, commits, files, talk, diffs, at }) {
  const sum = (k) => files.files.reduce((n, f) => n + (f[k] || 0), 0), list = (people) => people.map(who).join(', ');
  const said = (talk?.threads || []).map((t) => t.filter((n) => !n.system)).filter((t) => t.length), merge = canMerge(m);
  const facts = [['Merge request', `[!${m.iid}](${m.url}) in ${mdText(project)}`], ['Author', who(m.author)], ['Branches', `${mdCode(m.from)} into ${mdCode(m.to)}`],
    ['Status', `${m.draft ? 'draft, ' : ''}${statusWord(m.state)}${m.merged ? ` ${day(m.merged)} by ${who(m.mergedBy)}` : m.closed ? ` ${day(m.closed)}` : ''}${merge ? `. ${merge}` : ''}`],
    ['Pipeline', m.pipeline && `[${statusWord(m.pipeline.status)}](${m.pipeline.url})`], ['Reviewers', list(m.reviewers)], ['Assigned to', list(m.assignees)], ['Labels', m.labels.map((l) => mdCode(l)).join(', ')], ['Milestone', mdText(m.milestone)],
    ['Created', day(m.created)], ['Updated', day(m.updated)], ['Size', `${plural(files.files.length, 'file')}${files.more ? ' or more' : ''}, ${plural(sum('added'), 'line')} added, ${plural(sum('removed'), 'line')} removed`], ['Saved', stamp(at)]];
  return `${[
    `# ${mdText(m.title)}`, facts.filter(([, v]) => v).map(([k, v]) => `- **${k}:** ${v}`).join('\n'),
    '## Description', within(m.text, { site: m.url }) || 'None.',
    '## Commits', commitList(commits.commits, commits.more),
    '## Files', filesTable(files.files) + (files.more ? '\n\nThere are more files than are listed here.' : ''),
    ...(diffs && files.files.length ? ['## Diffs', diffSections(files.files, files.files.map((f) => (f.patch == null ? { left: true, why: 'Left out: GitLab says it is too large.' } : { text: f.patch })))] : []),
    ...(talk ? ['## Discussion', said.length ? said.map((t) => threadMd(t, m.url)).join('\n\n') + (talk.more ? '\n\nThere is more than is shown here.' : '') : 'None.'] : []),
  ].join('\n\n')}\n`;
}
