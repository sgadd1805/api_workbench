// The Release check page: is all of a story in a release branch? Its state, and what each result means in words. No DOM.
// main/releasecheck.js finds the commits, actions/releasecheck.js does the work, views/releasecheck.js draws it.
//
// Project.releaseCheck: { releases: 'release/*, hotfix/*' = which branches are releases, '' = as most name them; settingsFiles: 'config/*.yml' = files
//   with settings beside Spring's own and .env } | null. Results are never saved.
export const RELEASE_CHECK_DEFAULTS = { releases: '', settingsFiles: '' };
export const releaseSetup = (c) => ({ ...RELEASE_CHECK_DEFAULTS, ...(c || {}) });
export const wordsOf = (text) => String(text || '').split(',').map((x) => x.trim()).filter(Boolean);

// Check: { folder, folders, refs: main/releasecheck.js refs | null, story, release: { kind, name } | null, run: the check under way | null, result, error,
//   open: hash of the commit that was clicked | '', lines: what differs in it | null, fetching }
const checks = new Map(); // place id → Check, for this session
export function releaseCheckOf(place) {
  if (!checks.has(place)) checks.set(place, { folder: '', folders: [], refs: null, story: '', release: null, run: null, result: null, error: '', open: '', lines: null, fetching: false });
  return checks.get(place);
}
export const refKey = (r) => (r ? `${r.kind}\n${r.name}` : '');
export const refFrom = (key) => { const [kind, name] = key.split('\n'); return name ? { kind, name } : null; };
export const allRefs = (refs) => (refs ? [...refs.releases, ...refs.others, ...refs.tags] : []);

// ---- commits
const short = (h) => h.slice(0, 7), day = new Intl.DateTimeFormat([], { dateStyle: 'medium' }), time = new Intl.DateTimeFormat([], { dateStyle: 'medium', timeStyle: 'short' });
export const onDay = (iso) => { const d = new Date(iso); return !iso || Number.isNaN(+d) ? '' : day.format(d); };
const MISSING = new Set(['missing', 'reverted']), LOOK = new Set(['changed', 'undone']), LATER = { missing: 0, reverted: 0, changed: 1, undone: 1, only: 2, there: 3, picked: 4, in: 5, off: 6 };
export const isMissing = (c) => MISSING.has(c.state);
// The ones to look at first, and the newest first among those
export const commitsShown = (r) => r.commits.map((c, i) => [c, i]).sort(([a, i], [b, j]) => LATER[a.state] - LATER[b.state] || j - i).map(([c]) => c);
// → [what, class, why]
export function commitSays(c) {
  const as = c.by ? `${short(c.by.hash)} on ${onDay(c.by.date)}` : '';
  switch (c.state) {
    case 'missing': return ['Missing', 'error-text', 'No commit in the release has this change'];
    case 'reverted': return ['Undone in the release', 'error-text', `It was there until ${as}`];
    case 'changed': return ['Cherry-picked with changes', 'warn-text', `As ${as}${c.together ? ', with others in one commit' : ''}. ${c.differs === 1 ? '1 line differs' : `${c.differs.toLocaleString()} lines differ`}`];
    case 'undone': return ['Undone on main, not here', 'warn-text', `${as} took it out of main. The release still has it`];
    case 'picked': return ['Cherry-picked', 'assert-pass', `As ${as}, ${c.together ? 'with others in one commit' : 'the same change'}`];
    case 'there': return ['Already there', 'assert-pass', 'Its lines are in the release: cherry-picking it would change nothing'];
    case 'only': return ['Only in the release', 'warn-text', 'Main doesn\'t have this commit'];
    case 'off': return ['Not needed', 'hint', `Undone on main by ${as}`];
    default: return ['In the release', 'assert-pass', 'The same commit'];
  }
}
// In the order they were made, so that each one finds what it builds on. Undone ones can't be picked again as they are: git would find nothing to do.
export const pickCommand = (r) => { const l = r.commits.filter((c) => c.state === 'missing'); return l.length ? `git cherry-pick -x ${l.map((c) => c.hash).join(' ')}` : ''; };

// ---- what they need
const from = (hash) => `comes with ${short(hash)}`;
export function databaseSays(x) {
  if (x.state === 'there') return ['Already there', 'assert-pass', 'The release has the same changeset'];
  if (x.state === 'differs') return ['Different', 'warn-text', x.runOnChange ? 'The release has another text of it. It runs again when it changes' : 'The release has another text of it. Liquibase stops where the other one has run'];
  return ['Missing', 'error-text', x.id ? 'Run Liquibase after the cherry-pick' : 'Run it after the cherry-pick'];
}
export function settingSays(x) {
  switch (x.state) {
    case 'missing': return ['Missing', 'error-text', 'Comes with the cherry-pick'];
    case 'differs': return ['Different value', 'warn-text', x.hidden ? 'Secret: compared, but not shown' : `Now ${x.release || 'empty'}`];
    case 'there': return ['Already there', 'assert-pass', 'The release has the same value'];
    case 'none': return ['No value anywhere', 'error-text', 'The code has no default, so the service may not start'];
    case 'some': return [`No value for ${x.lacking.join(', ')}`, 'error-text', 'Other profiles have one, and the code has no default'];
    case 'empty': return ['No value anywhere', 'warn-text', 'The code has no default, so it stays empty'];
    default: return ['Set it on the server', 'warn-text', 'No settings file has this variable'];
  }
}
export const fileName = (f) => f.split('/').pop();
export const settingWhere = (x) => (x.read ? ['no settings file has it', x.state === 'some' ? `only some profiles have it, needed by ${short(x.commit)}` : `needed by ${short(x.commit)}`] : [`${fileName(x.file)}${x.when ? ` (${x.when.replace(/[()]/g, '')})` : ''}`, x.state === 'differs' ? `changed in ${short(x.commit)}` : from(x.commit)]);
export const comesWith = from;

// ---- the answer: [in a word, class, the sentence, what it needs]
const some = (n, one, more = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : more}`, and = (l) => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} and ${l.at(-1)}`);
export function verdictOf(r) {
  const counted = r.commits.filter((c) => c.state !== 'off'), n = counted.length, missing = counted.filter(isMissing).length, changed = counted.filter((c) => c.state === 'changed').length, undone = counted.filter((c) => c.state === 'undone').length;
  if (!r.commits.length) return ['Nothing found', 'warn-text', `no commit names ${r.story}, and no branch does`, ''];
  if (!n) return ['Nothing to release', 'hint', 'all of it was undone on main', ''];
  const notes = [changed && `${changed} ${changed === 1 ? 'was' : 'were'} cherry-picked with changes`, undone && `${undone} ${undone === 1 ? 'was' : 'were'} undone on main but not here`].filter(Boolean);
  const db = r.database.filter((x) => x.state !== 'there').length, set = r.settings.filter((x) => x.state !== 'there').length, none = r.settings.filter((x) => ['none', 'some', 'empty', 'outside'].includes(x.state)).length;
  const needs = [db && some(db, 'database change'), set && some(set, 'setting')].filter(Boolean), more = needs.length ? `The release also needs ${and(needs)}.${none ? ` ${none === 1 ? 'One setting isn\'t' : `${none} settings aren't`} set in the files for every profile.` : ''}` : '';
  if (missing === n) return ['No', 'error-text', n === 1 ? `its commit is missing from ${r.release}.` : `none of its ${n} commits are in ${r.release}.`, more];
  if (missing) return ['Not all of it', 'error-text', `${missing} of ${n} commits ${missing === 1 ? 'is' : 'are'} missing from ${r.release}${notes.length ? `, and ${and(notes)}` : ''}.`, more];
  const all = n === 1 ? 'its commit is' : `all ${n} commits are`;
  return notes.length ? ['Yes, with something to look at', 'warn-text', `${all} in ${r.release}, and ${and(notes)}.`, ''] : ['Yes', 'assert-pass', `${all} in ${r.release}.`, ''];
}

export function asText(r, name = '') {
  const line = ([a, , why], x) => `- ${x}: ${a}. ${why}`, [word, , says, needs] = verdictOf(r), part = (title, l) => (l.length ? ['', title, ...l] : []);
  return [`${r.story}${name ? ` ${name}` : ''} in ${r.release}: ${word}, ${says}`, ...(needs ? [needs] : []), `Checked ${time.format(r.at)}`,
    ...part('Commits', commitsShown(r).map((c) => line(commitSays(c), `${short(c.hash)} ${c.subject}`))),
    ...part('Database changes', r.database.map((x) => line(databaseSays(x), `${x.id || fileName(x.file)} (${x.does}, ${x.file})`))),
    ...part('Settings', r.settings.map((x) => line(settingSays(x), `${x.name}${x.hidden || x.value === undefined ? '' : ` = ${x.value}`} (${x.file || `${x.read.file}, line ${x.read.line}`})`))),
    ...r.warnings.map((w) => `Note: ${w}`)].join('\n');
}
