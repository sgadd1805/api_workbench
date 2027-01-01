// The Meeting notes page (meetnotes.js, views/meetnotes.js): Claude is sent a transcript only when its button is pressed, and a note is
// saved only from here too.
import { copyText } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { DB, S, saveDB, uid, viewOpen } from '../store.js';
import { chatOn } from '../chats.js';
import { showing } from '../groups.js';
import { baseName } from '../files.js';
import { cachedTokenValues } from '../tokens.js';
import { N, docNow, givenText, headText, isMine, kept, noteText, noteTitle, openDoc, questionText, readNotes, working } from '../meetnotes.js';
import { addTodo } from '../todos.js';
import { vaultNow, vaults } from '../vault.js';
import { openModal } from '../modal.js';
import { pageEl, renderPage } from '../views/index.js';
import { renderSideView } from '../views/activity.js';
import { keepingPlace } from '../views/keep.js';
import { fitFields, recordingName, showLine } from '../views/meetnotes.js';
import { openSetup } from './chat.js';
import { setPage } from './core.js';
import { openFile } from './files.js';
import { listenAt } from './meetings.js';
import { noteFolder, noteName, saveNote } from './vaultnotes.js';

const api = (op, opts) => window.electronAPI.meetingNotes(op, opts);
const call = (op, args) => window.electronAPI.claudeChat(op, args);
const failed = (r) => Object.assign(new Error(r.error), { kind: r.kind, unsent: r.unsent });
function draw() { const el = showing('meetnotes') && pageEl('meetnotes'); if (!el) return; keepingPlace(el, () => renderPage('meetnotes')); fitFields(el); }

async function loadList() {
  const r = await api('list'); Object.assign(N, r.ok ? { list: r.recordings, without: r.without } : { list: [], without: 0, error: r.error }); draw();
}
function open(of) {
  N.error = '';
  try {
    const d = openDoc(of); if (!d.vault) d.vault = vaultNow()?.path || '';
  } catch (err) { N.error = err.message; }
  draw(); return !N.error;
}
export async function openRecording(id) {
  if (!N.list?.some((r) => r.id === id)) await loadList();
  const r = await api('transcript', { id }), of = N.list.find((x) => x.id === id);
  if (!r.ok || !of) { N.error = r.error || 'This recording has no transcript any more'; N.key = ''; draw(); return; }
  open({ key: `rec:${id}`, kind: 'recording', id, raw: r.text, title: recordingName(of), started: of.started, seconds: of.seconds });
}

// ---- asking
// The lines as they are sent, without secrets. They are read again when one was left out.
async function collect(d) {
  const key = [...d.off].sort().join(); if (d.sent?.key === key) return;
  const r = await call('clean', { texts: [givenText(d), headText(d)], secrets: cachedTokenValues() }); if (!r.ok) throw failed({ ...r, unsent: true });
  d.sent = { key, text: r.texts[0], head: r.texts[1] };
}
async function start() {
  if (!chatOn()) return openSetup();
  const d = docNow(); if (!d || working(d)) return null;
  const job = `meeting:${uid()}`, mine = () => d.job === job; Object.assign(d, { job, state: 'reading', view: 'notes', problem: null }); draw();
  try {
    await collect(d); if (!mine()) return null;
    d.state = 'asking'; draw();
    const r = await call('job', { id: job, settings: DB.settings.chat, job: 'meeting', text: questionText(d.sent), secrets: cachedTokenValues() }); if (!mine()) return null;
    if (!r.ok) throw failed(r);
    d.notes = readNotes(r.answer, d);
    Object.assign(d, { state: 'done', added: null, at: 0, folder: d.folder || (DB.settings.vaultFolders?.meeting ?? 'Meetings'), name: d.saved?.name || noteName(noteTitle(d)) });
  } catch (err) {
    if (!mine()) return null;
    // Notes that are there already stay on the page.
    if (d.notes) { d.state = 'done'; notify(`The notes were not written again. ${err.message}${err.unsent ? '. Nothing was sent' : ''}`, 'error', 9000); } else Object.assign(d, { state: 'failed', problem: { text: err.message, kind: err.kind || '', unsent: !!err.unsent } });
  }
  draw(); return null;
}

// ---- saving
async function save(replace = false) {
  const d = docNow(); if (!d?.notes || d.saving) return;
  const vault = vaults().some((v) => v.path === d.vault) ? d.vault : vaultNow()?.path, text = noteText(d); if (!vault) return;
  d.saving = true;
  // Its own note is saved over as long as nobody changed that since.
  let r; try { r = await saveNote({ vault, folder: d.folder, name: d.name, text, was: d.saved?.text ?? null, replace }); } finally { d.saving = false; }
  if (r.there) { openModal({ title: `Replace ${baseName(r.there)}?`, ok: 'Replace', cancel: true, fields: [], hint: d.saved?.path === r.there ? 'This note was changed since it was saved from here. Those changes are lost.' : 'The vault has a note with this name in this folder already. To keep it, cancel and choose another name.', onOk: () => save(true) }); return; }
  if (r.error) { notify(`The note was not saved. ${r.error}.`, 'error', 9000); return; }
  Object.assign(d, { vault, saved: { path: r.path, name: noteName(d.name), text } });
  DB.settings.vaultFolders = { ...DB.settings.vaultFolders, meeting: noteFolder(d.folder) }; saveDB(); draw();
}

// ---- edits: kept as they are typed, without drawing the page again
export function onMeetNotesInput(el) {
  if (el.id === 'mt-paste') { N.paste = el.value; return true; }
  const d = docNow(); if (!d?.notes) return false;
  if (el.id === 'mt-title') { const own = d.name === noteName(noteTitle(d)); d.notes.title = el.value; if (own && !d.saved) { d.name = noteName(noteTitle(d)); const name = document.getElementById('mt-name'); if (name) name.value = d.name; } return true; }
  if (el.id === 'mt-summary') { d.notes.summary = el.value; fitFields(el.parentElement); return true; }
  if (el.id === 'mt-folder' || el.id === 'mt-name') { d[el.id.slice(3)] = el.value; return true; }
  const { mt, i, key } = el.dataset; if (!mt || key === 'on') return false;
  d.notes[mt][+i][key] = el.value; if (key === 'text') fitFields(el.closest('ul')); return true;
}
export function onMeetNotesChange(el) {
  const d = docNow(); if (!d?.notes) return false;
  if (el.id === 'mt-vault') { d.vault = el.value; return true; }
  if (el.id === 'mt-whole') { d.whole = el.checked; return true; }
  if (el.dataset.mt && el.dataset.key === 'on') d.notes[el.dataset.mt][+el.dataset.i].on = el.checked;
  else if (el.dataset.key !== 'who') return !!el.dataset.mt;
  draw(); return true; // the button counts my own to-dos
}

export const meetNotesActions = {
  'open-meetnotes'() { setPage('meetnotes'); draw(); return loadList(); },
  'mt-recording'(d) { return openRecording(d.id); },
  // From the Audio page
  'mt-from-audio'(d) { setPage('meetnotes'); return openRecording(d.id); },
  async 'mt-file'() {
    const path = await window.electronAPI.pickFile({ title: 'Open a transcript', filters: [{ name: 'Transcripts', extensions: ['vtt', 'srt', 'txt', 'md'] }] }); if (!path) return;
    const r = await api('file', { path }); if (!r.ok) { N.error = r.error; draw(); return; }
    open({ key: `file:${path}`, kind: 'file', raw: r.text, title: baseName(path).replace(/\.\w+$/, ''), started: r.changed });
  },
  'mt-paste'() { N.pasting = !N.pasting; draw(); if (N.pasting) document.getElementById('mt-paste')?.focus(); },
  'mt-use-paste'() { if (open({ key: `paste:${uid()}`, kind: 'paste', raw: N.paste, title: '', started: Date.now() })) Object.assign(N, { paste: '', pasting: false }); },
  'mt-back'() { N.key = ''; draw(); return loadList(); },
  'mt-start': start,
  'mt-again'() { openModal({ title: 'Write the notes again?', ok: 'Write again', cancel: true, fields: [], hint: 'The transcript is sent to Claude once more. The notes shown here are replaced, with your changes to them. A note you saved stays as it is.', onOk: start }); },
  'mt-stop'() { const d = docNow(); if (!d || !working(d)) return; const { job } = d; Object.assign(d, { job: '', state: d.notes ? 'done' : 'idle' }); call('stop', { id: job }); draw(); },
  async 'mt-sent'() {
    const d = docNow(); if (!d) return; d.view = d.view === 'sent' ? 'notes' : 'sent'; draw();
    if (d.view !== 'sent' || working(d) || d.state === 'done') return;
    try { await collect(d); } catch (err) { d.problem = { text: err.message, kind: '', unsent: true }; } draw();
  },
  'mt-off'(x) {
    const d = docNow(), n = +x.n; if (!d || working(d)) return;
    if (!d.off.delete(n)) d.off.add(n);
    draw(); if (d.view === 'sent' && d.state !== 'done') collect(d).then(draw, () => {});
  },
  'mt-line'(x) { const d = docNow(); if (d) { d.at = +x.n; showLine(d.at); } },
  'mt-listen'(x) { const d = docNow(); return listenAt(d.id, +x.at); },
  'mt-add'(x) {
    const d = docNow(), list = d.notes[x.part]; list.push({ text: '', ...(x.part === 'todos' && { who: 'Me', due: '' }), lines: [], own: true, on: true }); draw();
    document.querySelector(`.mt-item [data-mt="${x.part}"][data-i="${list.length - 1}"][data-key="text"]`)?.focus();
  },
  'mt-save'() { return save(); },
  'mt-open'() { const d = docNow(); if (d?.saved) openFile(d.saved.path); },
  async 'mt-copy'() { await copyText(noteText(docNow())); notify('Copied'); },
  'mt-todos'() {
    const d = docNow(); if (!d?.notes || d.added !== null) return;
    const mine = kept(d.notes.todos).filter(isMine); for (const t of [...mine].reverse()) addTodo(`${t.text.trim()}${t.due.trim() ? ` (by ${t.due.trim()})` : ''}`); // each goes on top
    d.added = mine.length; saveDB(); draw(); if (viewOpen('todos')) renderSideView();
  },
};
