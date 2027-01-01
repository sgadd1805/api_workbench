// The Release check page (views/releasecheck.js): which story and release, running the check (main/releasecheck.js), and what is done with its result.
import { copyText } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { currentPlace, saveDB } from '../store.js';
import { onePath } from '../files.js';
import { codeFolders, titleOf } from '../rally.js';
import { RELEASE_CHECK_DEFAULTS, allRefs, asText, pickCommand, refFrom, refKey, releaseCheckOf, releaseSetup, wordsOf } from '../releasecheck.js';
import { openModal } from '../modal.js';
import { renderPage, pageEl } from '../views/index.js';
import { keepingPlace } from '../views/keep.js';
import { showing } from '../groups.js';
import { stories as st, storyNow, ticketOf } from '../stories.js';
import { setPage } from './core.js';
import { gitPageActions } from './gitpage.js';

const api = (op, args) => window.electronAPI.releaseCheck(op, args), now = () => releaseCheckOf(currentPlace().id);
function draw() { if (!showing('releasecheck')) return; const el = pageEl('releasecheck'); if (el) keepingPlace(el, () => renderPage('releasecheck')); else renderPage('releasecheck'); }
const empty = { run: null, result: null, error: '', open: '', lines: null };

// The project's code, else a folder open in VS Code, else one of a project's
async function findFolder(p, ck, wanted = '') {
  const own = p.codeFolder, here = own ? [] : (await window.electronAPI.openFolders()) || [];
  ck.folders = own ? [own] : [...new Set([...here, ...codeFolders().map((x) => x.codeFolder)].map(onePath))];
  const folder = [wanted, ck.folder].find((f) => f && ck.folders.includes(f)) || ck.folders[0] || '';
  if (folder !== ck.folder) Object.assign(ck, { ...empty, folder, refs: null, release: null });
}
async function readRefs(p, ck) {
  if (!ck.folder) { draw(); return; }
  const asked = ck.reading = {}, r = await api('refs', { folder: ck.folder, releases: wordsOf(releaseSetup(p.releaseCheck).releases) }); if (ck.reading !== asked) return;
  if (!r.ok) { Object.assign(ck, { refs: { releases: [], others: [], tags: [], fetched: 0, canFetch: false }, error: r.error }); draw(); return; }
  ck.refs = r; if (!allRefs(r).some((b) => refKey(b) === refKey(ck.release))) ck.release = r.releases[0] || null;
  draw();
}
async function check() {
  const p = currentPlace(), ck = now(); if (!ck.folder || !ck.story.trim() || !ck.release) return;
  const mine = {}, s = releaseSetup(p.releaseCheck); Object.assign(ck, { ...empty, run: mine }); draw();
  let r; try { r = await api('check', { folder: ck.folder, story: ck.story.trim(), release: ck.release, releases: wordsOf(s.releases), settingsFiles: wordsOf(s.settingsFiles) }); } catch (err) { r = { ok: false, error: err.message }; }
  if (ck.run !== mine) return; // asked again, or for another one
  ck.run = null; if (r.ok) ck.result = r; else ck.error = r.error;
  draw();
}
async function open({ story = '', folder = '' } = {}) {
  const p = currentPlace(), ck = now(); setPage('releasecheck'); await findFolder(p, ck, folder);
  const other = !!story && story !== ck.story; if (other) Object.assign(ck, { ...empty, story });
  await readRefs(p, ck); if (story && ck.release && (other || !ck.result)) await check();
}

export const releaseCheckActions = {
  'open-releasecheck': () => open(),
  // From Story changes: the story that is open there
  'rk-story'() { const s = storyNow(); return s && open({ story: ticketOf(s) || s.branch, folder: st.folder }); },
  async 'rk-choose'() { const p = currentPlace(), folder = await window.electronAPI.pickFolder(); if (!folder) return; p.codeFolder = onePath(folder); saveDB(); await open(); },
  'rk-check': check,
  async 'rk-fetch'() {
    const p = currentPlace(), ck = now(); if (ck.fetching) return; ck.fetching = true; draw();
    let r; try { r = await window.electronAPI.gitRepo('fetch', { folder: ck.folder }); } catch (err) { r = { ok: false, error: err.message }; }
    ck.fetching = false; if (!r.ok) notify(`Not fetched: ${r.error}`, 'error', 9000);
    await readRefs(p, ck); if (r.ok && ck.result) await check();
  },
  async 'rk-open'(d) {
    const ck = now(), c = ck.result?.commits.find((x) => x.hash === d.hash); if (!c) return; ck.open = ck.open === c.hash ? '' : c.hash; ck.lines = null; draw();
    if (!ck.open || c.state !== 'changed' || c.together) return;
    const r = await api('lines', { folder: ck.folder, a: c.hash, b: c.by.hash }); if (ck.open !== c.hash) return; ck.lines = r; draw();
  },
  'rk-close'() { now().open = ''; draw(); },
  async 'rk-commit'(d) { await gitPageActions['open-git-page'](); return gitPageActions['gp-select'](d); },
  async 'rk-copy-id'(d) { await copyText(d.hash); notify('Commit id copied', 'info', 2000); },
  async 'rk-command'() { await copyText(pickCommand(now().result)); notify('Copied. Run it on a branch made from the release'); },
  async 'rk-copy'() { const { result } = now(); await copyText(asText(result, titleOf(result.story)?.name)); notify('Copied'); },
  'rk-options'() {
    const p = currentPlace(), s = releaseSetup(p.releaseCheck);
    openModal({ title: 'Release check', ok: 'Save', fields: [
      { key: 'releases', label: 'Branches that are releases', value: s.releases, placeholder: 'release/*, releases/*, release-*, hotfix/*', hint: 'Names with * for anything, separated by commas. The one with the highest version is chosen at first.' },
      { key: 'settingsFiles', label: 'More files with settings', value: s.settingsFiles, placeholder: 'config/*.yml', hint: 'Spring\'s application and bootstrap files and .env are looked at anyway.' }],
    onOk(v) {
      const next = { releases: v.releases.trim(), settingsFiles: v.settingsFiles.trim() }; p.releaseCheck = Object.keys(RELEASE_CHECK_DEFAULTS).some((k) => next[k]) ? next : null; saveDB();
      const ck = now(); ck.release = null; return readRefs(p, ck).then(() => (ck.result ? check() : null));
    } });
  },
};
export function onReleaseCheckInput(el) {
  if (el.id !== 'rk-story') return false; const ck = now(); ck.story = el.value;
  const b = document.querySelector('[data-action="rk-check"]'); if (b) b.disabled = !ck.story.trim() || !ck.release || !!ck.run; return true;
}
export function onReleaseCheckChange(el) {
  const ck = now();
  if (el.id === 'rk-story') return true;
  if (el.id === 'rk-release') { ck.release = refFrom(el.value); if (ck.story.trim() && ck.release) check(); else draw(); return true; }
  if (el.id === 'rk-folder') { Object.assign(ck, { ...empty, folder: el.value, refs: null, release: null }); draw(); readRefs(currentPlace(), ck); return true; }
  return false;
}
export function onReleaseCheckKey(e) {
  if (e.target.id === 'rk-story' && e.key === 'Enter') { e.preventDefault(); check(); return true; }
  if (e.target.dataset?.action === 'rk-open' && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); releaseCheckActions['rk-open'](e.target.dataset); return true; }
  return false;
}
