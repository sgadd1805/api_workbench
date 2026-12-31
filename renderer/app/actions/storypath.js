// The four steps on a Rally ticket's page, from its branch to its merge request (storypath.js, views/storypath.js). The third is
// actions/storycheck.js. Rally and GitLab are only read: the merge request is made on GitLab's own page, which opens filled in.
import { $, copyText } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { currentProject, saveDB } from '../store.js';
import { showing } from '../groups.js';
import { rally, branchName, codeFolderFor } from '../rally.js';
import { failedStep, failedTests, newMrUrl, pathNow, pathOf, plainDraft, pushedState, startsFor, targetOf, testsFact, onServer } from '../storypath.js';
import { newPipeline, newStep, onRunChanged, runs } from '../pipelines.js';
import { gitPage } from '../gitpage.js';
import { excerpt } from '../buildfix.js';
import { cachedTokenValues } from '../tokens.js';
import { forgetBranch, renderStatusBar } from '../views/index.js';
import { joinPath } from '../../shared/paths.js';
import { pipelineRunning, runPipeline } from './pipelines.js';
import { bindPath } from './storycheck.js';
import { onCodeRead, readCode, rerenderRally } from './rally.js';
import { refreshGit } from './gitpage.js';
import { loadRepo } from './git.js';
import { openFile } from './files.js';
import { topicAbout } from './chat.js';
import { showUncovered } from './coverage.js';
import { untested } from '../coverage.js';

const api = () => window.electronAPI;
// ---- git
// One operation at a time, and the rest of the app follows: the Git page, the status bar, this page. → whether it went well
async function git(now, busy, op, args) {
  const { at, folder, o } = now; if (at.busy || gitPage(folder).busy) return false;
  Object.assign(at, { busy, error: '' }); rerenderRally();
  let r; try { r = await api().gitRepo(op, { folder, ...args }); } catch (err) { r = { ok: false, error: err.message }; }
  at.busy = ''; if (!r.ok) at.error = r.error;
  forgetBranch(folder); renderStatusBar(); loadRepo({ force: true }); if (currentProject()?.codeFolder === folder) refreshGit();
  await readCode(o); return r.ok;
}
async function create() {
  const now = pathNow(); if (!now) return; const { o, at, p, sides } = now;
  const starts = startsFor(o.refs, sides.main), from = starts.find((s) => s.key === at.from) || starts[0], name = (at.name ?? branchName(o.item)).trim(); if (!name) return;
  if (from?.fetch && !(await git(now, 'Reading the server\'s branches…', 'fetch', {}))) { if (at.error) { at.error = `The server's branches couldn't be read, so nothing was made: ${at.error}`; rerenderRally(); } return; }
  if (!(await git(now, 'Making the branch…', 'createBranch', { name, ...(from && { from: from.ref }), checkout: true }))) return;
  p.storyPath.branches[o.id] = `local\n${name}`; saveDB(); Object.assign(at, { step: '', name: null }); notify(`Created ${name}`); rerenderRally();
}

// ---- what the branch has, and its merge request; read again whenever the branches were
async function follow() {
  const now = pathNow(); if (!now?.branch) return; const { at, folder, sides, branch, o } = now;
  const key = [sides.main?.hash, branch.hash].join('\n');
  if (sides.main && at.info?.key !== key) {
    const ref = (s) => ({ folder, ref: { kind: s.kind, name: s.name } }), r = await api().gitRepo('compareBranches', { folder, a: ref(sides.main), b: ref(branch), since: true, spaces: true });
    if (r.ok) at.info = { key, from: r.from, to: r.to, commits: r.commits, more: r.more, behind: r.behind }; if (rally.open === o) rerenderRally();
  }
  await readCover();
  if (!at.mrAt || Date.now() - at.mrAt > 60_000) await readMr();
}
// Which of its changed lines no test runs, from the report that the last run left
async function readCover() {
  const now = pathNow(), { at, folder, sides, branch, o } = now || {}; if (!branch?.current || !at.info || !sides.main) return;
  const ref = (s) => ({ folder, ref: { kind: s.kind, name: s.name } }), { info } = at, r = await api().gitRepo('coverage', { folder, a: ref(sides.main), b: ref(branch), from: info.from, to: info.to }); if (at.info !== info) return;
  const was = JSON.stringify(at.cover), offer = r.ok && r.build && ['none', 'noxml'].includes(r.state) ? await api().gitRepo('coverageCommand', { folder }) : null;
  at.cover = r.ok ? { ...r, info: info.key, command: offer?.ok && samePath(offer.cwd, folder) ? offer.command : '' } : null; if (rally.open === o && JSON.stringify(at.cover) !== was) rerenderRally();
}
const samePath = (a, b) => a.replace(/[\\/]+$/, '') === b.replace(/[\\/]+$/, '');
async function readMr() {
  const now = pathNow(); if (!now?.branch) return; const { at, folder, p, branch, o } = now, asked = at.mrAsked = {}; at.mrAt = Date.now();
  const found = await api().gitlab('find', { folder }), chosen = p.gitlab && found.servers?.some((s) => s.id === p.gitlab.server) ? p.gitlab : null, place = found.ok ? chosen || found.place : null; if (at.mrAsked !== asked) return;
  at.place = place && { ...place, url: found.servers.find((s) => s.id === place.server)?.url || '' }; at.mrError = found.ok ? '' : found.error;
  const { name } = pushedState(branch, o.refs), away = o.refs.remote.some((b) => onServer(b.name, o.refs.remotes) === name);
  if (place && (away || at.mr)) {
    const here = { server: place.server, path: place.path }, l = await api().gitlab('mrs', { ...here, source: name, state: '' }); if (at.mrAsked !== asked) return;
    if (!l.ok) at.mrError = l.error;
    else {
      // An open one, else the newest that was merged; a closed one doesn't count
      const hit = l.list.find((m) => m.state === 'opened') || l.list.find((m) => m.state === 'merged'), r = hit && await api().gitlab('mr', { ...here, iid: hit.iid }); if (at.mrAsked !== asked) return;
      at.mr = r ? (r.ok ? r.item : { ...hit, can: '', pipeline: null }) : null;
    }
  } else at.mr = null;
  if (rally.open === o) rerenderRally();
}

// ---- tests
// What is chosen to run, as a pipeline: one of the project's, or a command on its own
function chosenRun(p) {
  const t = p.storyPath.tests; if (t?.pipeline) return p.pipelines.find((x) => x.id === t.pipeline) || null;
  const command = t?.command?.trim(); return command ? newPipeline({ id: `story-tests-${p.id}`, name: command, steps: [newStep('tests', { name: 'Tests', command })] }) : null;
}
async function runTests() {
  const now = pathNow(); if (!now?.branch?.current) return; const { at, o, p, branch } = now, pl = chosenRun(p); if (!pl) return;
  const before = runs.get(pl.id), other = pipelineRunning(); at.error = '';
  if (other) { at.error = `${other.name} is still running. One pipeline runs at a time.`; rerenderRally(); return; }
  const done = runPipeline(p, pl, { unattended: true }), mine = runs.get(pl.id);
  if (!mine || mine === before) { at.error = (await done).message; rerenderRally(); return; }
  const tests = at.tests = { pipelineId: pl.id, run: mine.run, state: 'running', message: '', hash: branch.hash, dirty: o.refs.files.length }; Object.assign(at, { step: 'tests', log: false }); rerenderRally();
  const end = await done; Object.assign(tests, { state: end.state, message: end.message });
  if (at.step === 'tests' && end.state === 'passed') at.step = ''; // on to the next step
  notify(`${o.id}: ${end.state === 'passed' ? 'the tests passed' : end.state === 'stopped' ? 'the tests were stopped' : 'the tests failed'}`, end.state === 'failed' ? 'error' : 'info');
  if (rally.open === o) await readCode(o);
}
let soon = 0;
onRunChanged(() => { const o = rally.open, folder = codeFolderFor(); if (!o || !folder || pathOf(folder, o.id).tests?.state !== 'running') return; soon ||= setTimeout(() => { soon = 0; rerenderRally(); }, 300); });
const badLines = (tests) => failedStep(tests.run)?.lines || [];
async function openTest(d) {
  const now = pathNow(), t = now?.at.tests && failedTests(badLines(now.at.tests))[+d.i]; if (!t?.line) return;
  const { folder } = now, r = await api().buildFix('find', { root: folder, cwd: folder, lines: [t.line] }), f = r.ok && r.files[0];
  if (!f || !f.lines.length && !/\.\w+:1$|FAILED|\[ERROR\]/.test(t.line)) { notify(`The file of ${t.name} wasn't found in the project's folder`, 'error'); return; }
  openFile(f.full || joinPath(folder, f.path), { at: { line: f.lines[0] || 1, col: 1, length: 0 } });
}
async function why() {
  const now = pathNow(), { tests } = now?.at || {}; if (!tests) return null;
  const step = failedStep(tests.run), r = await api().claudeChat('clean', { texts: [`${step?.what || tests.run.name}\n${step?.message || ''}\n${excerpt(badLines(tests))}`], secrets: cachedTokenValues() });
  if (!r.ok) return notify(r.error, 'error');
  return topicAbout({ title: `${now.o.id}: why the tests failed`, placeId: now.p.id, given: [{ key: 'output', text: r.texts[0] }] });
}

// ---- the merge request
// A link that was clicked goes to the person's own browser, in VS Code too, where GitLab couldn't be shown in a tab.
function follows(url) { const a = document.createElement('a'); Object.assign(a, { href: url, target: '_blank', rel: 'noopener' }); a.style.display = 'none'; document.body.append(a); a.click(); a.remove(); }
async function openMr() {
  let now = pathNow(); if (!now?.branch) return; const { at, ch } = now, draft = ch.merge; if (!at.place?.url || draft?.state !== 'done' || !draft.title.trim()) return;
  if (!pushedState(now.branch, now.o.refs).pushed && !(await pushIt())) return;
  const { o } = now; now = pathNow(); if (now?.o !== o || !now.branch) return; // another ticket was opened meanwhile
  const windows = /Windows/.test(navigator.userAgent || ''); // which can't open longer links
  const { url, cut } = newMrUrl(at.place, { from: pushedState(now.branch, now.o.refs).name, to: targetOf(now), title: draft.title.trim(), text: draft.text }, windows ? 2000 : 8000);
  if (cut) { await copyText(draft.text); notify('The description is too long for a link, so it was copied. Paste it into the description in GitLab.', 'info', 12000); }
  at.opened = true; follows(url); rerenderRally();
}
async function pushIt() {
  const now = pathNow(); if (!now?.branch || now.branch.kind !== 'local') return false;
  const ok = await git(now, 'Pushing…', 'push', { branch: now.branch.name }); if (ok) notify(`Pushed ${now.branch.name}`); return ok;
}

bindPath({ testsFact: () => { const now = pathNow(); return now?.branch ? testsFact(now.at.tests, now.branch) : ''; }, toMerge: () => { const now = pathNow(); if (now) now.at.step = 'merge'; } });
onCodeRead(() => follow());
// Back from an editor, a terminal or GitLab: what was committed, pushed or made there shows.
let seen = 0;
export const initStoryPath = () => window.addEventListener('focus', () => {
  const o = rally.open; if (!o?.item || !showing('rally') || Date.now() - seen < 2000) return; seen = Date.now();
  const at = pathNow()?.at; if (at?.busy) return; if (at?.opened) at.mrAt = 0; readCode(o);
});

const go = (step) => { const now = pathNow(); if (now) { Object.assign(now.at, { step, error: '' }); rerenderRally(); } };
export const storyPathActions = {
  'sp-step'(d) { go(d.step); },
  'sp-create': create,
  'sp-use'() { const now = pathNow(), v = $('sp-branch')?.value; if (!now || !v) return; now.p.storyPath.branches[now.o.id] = v; saveDB(); Object.assign(now.at, { step: '', mr: undefined, mrAt: 0 }); rerenderRally(); follow(); },
  'sp-other'() { const now = pathNow(); if (now) { now.at.picking = !now.at.picking; rerenderRally(); } },
  async 'sp-switch'() { const now = pathNow(); if (now?.branch && await git(now, 'Switching…', 'switchTo', { ref: { kind: now.branch.kind, name: now.branch.name } })) notify(`On ${pushedState(now.branch, now.o.refs).name}`); },
  'sp-run': runTests,
  'sp-stop'() { const t = pathNow()?.at.tests; if (t) runs.get(t.pipelineId)?.stop(); },
  'sp-log'() { const now = pathNow(); if (now) { now.at.log = !now.at.log; rerenderRally(); } },
  'sp-test': openTest,
  'sp-cover'(d) { const now = pathNow(), f = now?.at.cover?.files[+d.i]; if (!f) return null; const side = (s) => ({ folder: now.folder, kind: s.kind, name: s.name }); return showUncovered(side(now.sides.main), side(now.branch), { file: f.path, line: untested(now.at.cover, f.path)[0] }); },
  'sp-cover-on'() { const now = pathNow(); if (!now?.at.cover?.command) return null; now.p.storyPath.tests = { command: now.at.cover.command }; saveDB(); rerenderRally(); return runTests(); },
  'sp-why': why,
  async 'sp-detect'() {
    const now = pathNow(); if (!now) return;
    const cmds = [...new Set((await api().taskDetect(now.folder)).map((f) => /^(\S*(?:mvn|gradle)\S*) /.exec(f.command)?.[1]).filter(Boolean))].map((tool) => `${tool} test`);
    if (!cmds.length) { notify('No Maven or Gradle build found in the project\'s folder. Type the command that runs your tests.', 'error', 7000); return; }
    now.p.storyPath.tests = { command: cmds[0] }; saveDB(); rerenderRally();
  },
  'sp-plain'() { const now = pathNow(); if (!now) return; now.ch.merge = { state: 'done', ...plainDraft(now.o.item, now.at.info?.commits || []) }; rerenderRally(); },
  'sp-open': openMr,
  'sp-push': pushIt,
  'sp-again'() { const now = pathNow(); if (now) { now.at.mrAt = 0; readCode(now.o); } },
};
export function onStoryPathInput(el) {
  if (!/^sp-/.test(el.id)) return false;
  const now = pathNow(); if (!now) return true; const { at, ch, p } = now;
  if (el.id === 'sp-name') at.name = el.value;
  else if (el.id === 'sp-command') { p.storyPath.tests = { command: el.value }; saveDB(); const run = document.querySelector('[data-action="sp-run"]'); if (run) run.disabled = !el.value.trim() || !now.branch?.current; }
  else if (ch.merge?.state === 'done' && el.id === 'sp-title') ch.merge.title = el.value;
  else if (ch.merge?.state === 'done' && el.id === 'sp-text') ch.merge.text = el.value;
  return true;
}
export function onStoryPathChange(el) {
  if (el.id === 'story-project') { rally.folder = el.value; const { open } = rally; Object.assign(open, { refs: null }); readCode(open); rerenderRally(); return true; }
  if (!/^sp-/.test(el.id)) return false;
  const now = pathNow(); if (!now) return true;
  if (el.id === 'sp-from') now.at.from = el.value;
  else if (el.id === 'sp-target') now.at.target = el.value;
  else if (el.id === 'sp-tests') { now.p.storyPath.tests = el.value ? { pipeline: el.value } : { command: '' }; saveDB(); } else return true;
  rerenderRally(); return true;
}
