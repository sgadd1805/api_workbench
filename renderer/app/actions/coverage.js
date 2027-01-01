// Test coverage of what the Compare branches page compares (coverage.js, views/coverage.js, main/coverage.js).
import { notify } from '../../shared/notify.js';
import { DB, currentPlace, saveDB } from '../store.js';
import { showing } from '../groups.js';
import { branchState, compareFolder, filesShown } from '../branches.js';
import { coverKey, coverOf, stopsIn } from '../coverage.js';
import { newPipeline, newStep, onRunChanged, runs } from '../pipelines.js';
import { openModal } from '../modal.js';
import { bindCoverage, compareSides, openBranchFile, rerenderBranches, sideArgs } from './branches.js';
import { pipelineRunning, runPipeline } from './pipelines.js';

const now = () => branchState(compareFolder());
const git = (op, args) => window.electronAPI.gitRepo(op, args);

// Reads the reports for what is compared now. The strip appears once that is done, below what is already there.
export async function readCoverage(st) {
  const key = coverKey(st); if (!key || !st.result.files.length) return;
  const asked = st.coverAsked = {}, r = await git('coverage', { folder: st.folder, a: sideArgs(st.a), b: sideArgs(st.b), from: st.result.from, to: st.result.to, spaces: st.spaces });
  if (st.coverAsked !== asked || coverKey(st) !== key) return;
  const { ok, error, ...data } = r, cover = { key, data: ok ? data : null, error: ok ? '' : error };
  if (JSON.stringify(cover) === JSON.stringify(st.cover)) return;
  st.cover = cover; st.coverAt = null; rerenderBranches();
}
bindCoverage(readCoverage);

async function goTo(st, { file, line }) {
  const f = st.result?.files.find((x) => x.path === file); if (!f) return;
  if (st.diff?.file !== file || !st.diff.patch) await openBranchFile(st, f); else rerenderBranches();
  const el = document.querySelector(`.gp-diff [data-cover-line="${line}"]`); if (!el) return;
  for (const old of document.querySelectorAll('.gp-diff .diff-current')) old.classList.remove('diff-current');
  el.classList.add('diff-current'); el.scrollIntoView({ block: 'center' });
}
function next() {
  const st = now(), stops = stopsIn(coverOf(st), filesShown(st).map((f) => f.path)); if (!stops.length) return notify('No file that is listed has one');
  const at = st.coverAt, i = at ? stops.findIndex((s) => s.file === at.file && s.line === at.line) : stops.findIndex((s) => s.file === st.diff?.file) - 1;
  st.coverAt = stops[(Math.max(i, -1) + 1) % stops.length];
  return goTo(st, st.coverAt);
}
// From a ticket: the comparison, at a line of it. a, b: sides, as branches.js has them
export async function showUncovered(a, b, at) {
  compareFolder(b.folder); const st = now(); Object.assign(st, { since: true, spaces: true, list: 'files' });
  await compareSides(a, b); await readCoverage(st); st.coverAt = at; await goTo(st, at);
}

async function start(st, ask) {
  if (!st.b || st.coverRun?.state === 'running') return null;
  const { folder } = st.b, r = await git('coverageCommand', { folder }); if (!r.ok) return notify(r.error, 'error');
  if (!r.command) return notify('No Maven or Gradle build found', 'error');
  const known = DB.settings.coverage?.[folder]; if (known && !ask) return run(st, known, r.cwd);
  openModal({ title: 'Run the tests with coverage', ok: 'Run', hint: `Runs in ${r.cwd}. Your build tool downloads JaCoCo if it doesn't have it yet. The command is remembered for this folder.`,
    fields: [{ key: 'command', label: 'Command', value: known || r.command }], onOk(v) { const command = v.command.trim(); if (!command) return; (DB.settings.coverage ||= {})[folder] = command; saveDB(); run(st, command, r.cwd); } });
  return null;
}
async function run(st, command, cwd) {
  const p = currentPlace(), other = pipelineRunning(); if (other) return notify(`${other.name} is still running. One pipeline runs at a time.`, 'error', 8000);
  const pl = newPipeline({ id: `coverage-${p.id}`, name: 'Tests with coverage', steps: [newStep('tests', { name: 'Tests', command, cwd })] }), before = runs.get(pl.id);
  const done = runPipeline(p, pl, { unattended: true }), mine = runs.get(pl.id); if (!mine || mine === before) return notify((await done).message, 'error', 8000);
  const it = st.coverRun = { run: mine.run, id: pl.id, state: 'running', message: '', log: false }; rerenderBranches();
  const end = await done, step = mine.run.steps[0]; Object.assign(it, { state: end.state, message: end.state === 'failed' ? step.message || end.message : '' });
  await readCoverage(st);
  if (end.state === 'stopped' || (end.state === 'passed' && coverOf(st)?.state === 'ok')) st.coverRun = null;
  rerenderBranches(); if (!showing('branches')) notify(end.state === 'passed' ? 'The tests ran with coverage' : end.state === 'stopped' ? 'The tests were stopped' : 'The tests failed', end.state === 'failed' ? 'error' : 'info');
  return null;
}
let soon = 0;
onRunChanged(() => { const r = now().coverRun; if (r?.state === 'running' && r.log) soon ||= setTimeout(() => { soon = 0; if (showing('branches')) rerenderBranches(); }, 300); });
// Back from a terminal or an IDE, where the tests may have run
let seen = 0;
export const initCoverage = () => window.addEventListener('focus', () => { const st = now(); if (!st.result || !showing('branches') || Date.now() - seen < 2000) return; seen = Date.now(); readCoverage(st); });

export const coverageActions = {
  'cv-run': (d) => start(now(), !!d.ask),
  'cv-stop'() { const r = now().coverRun; if (r) runs.get(r.id)?.stop(); },
  'cv-log'() { const r = now().coverRun; if (r) { r.log = !r.log; rerenderBranches(); } },
  'cv-close'() { now().coverRun = null; rerenderBranches(); },
  'cv-next': next,
};
