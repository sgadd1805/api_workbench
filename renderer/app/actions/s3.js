// S3 files: finding buckets, going through folders, showing the start of a file and downloading one. Signing in is actions/aws.js.
import { copyText } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { currentPlace, saveDB } from '../store.js';
import { showing } from '../groups.js';
import { baseName, newFolder, placeOf, s3Address, pageSignIn } from '../aws.js';
import { ask, isDrawing, loadFor, needsReading, now, onAwsReload, readMe, rerender, here } from './aws.js';
import { setPage } from './core.js';

async function readBuckets(p, st, { more = false } = {}) {
  const l = st.s3, asked = l.asked = {}; Object.assign(l, { loading: true, error: '' }); rerender(st);
  const r = await ask(p, st, 's3Buckets', { next: more ? l.next : '' });
  if (l.asked !== asked) return;
  Object.assign(l, { loading: false }, r.ok ? { buckets: [...(more ? l.buckets || [] : []), ...r.buckets], next: r.next } : { error: r.error, ...(!more && { buckets: null, next: '' }) });
  rerender(st);
}
async function readFolder(p, st, o, { more = false } = {}) {
  const asked = o.asked = {}; Object.assign(o, { loading: true, error: '', ...(!more && { next: '' }) }); rerender(st);
  const r = await ask(p, st, 's3List', { bucket: o.bucket, prefix: o.prefix + o.begins, next: o.next });
  if (o.asked !== asked) return;
  Object.assign(o, { loading: false }, r.ok ? { folders: [...(more ? o.folders : []), ...r.folders], files: [...(more ? o.files : []), ...r.files], next: r.next } : { error: r.error, ...(!more && { files: null, folders: [] }) });
  if (st.s3.open === o) rerender(st);
}
async function readFile(p, st, o, f) {
  o.file = f; Object.assign(f, { loading: true, error: '' }); rerender(st);
  const r = await ask(p, st, 's3File', { bucket: o.bucket, key: f.key });
  if (st.s3.open !== o || o.file !== f) return;
  Object.assign(f, { loading: false }, r.ok ? { text: r.text, cut: r.cut, zip: r.zip, type: r.type, read: true, size: r.size, changed: r.changed || f.changed } : { error: r.error }); rerender(st);
}
export async function loadS3({ again = false } = {}) {
  const p = currentPlace(), st = now();
  if (!await readMe(p, st, again)) return;
  st.read.s3 = true;
  if (!st.s3.buckets || again) readBuckets(p, st);
  const o = st.s3.open; if (o && (again || !o.files)) { readFolder(p, st, o); if (o.file) readFile(p, st, o, o.file); }
}
onAwsReload(() => { if (showing('s3')) loadS3({ again: true }); });
export function followS3() { if (showing('s3') && needsReading(now(), 's3')) loadFor(now(), 's3', loadS3); }

// Opens a folder, or the folder of a file and the file.
function go(p, st, { bucket, prefix, key }) {
  const o = st.s3.open = { ...newFolder(bucket, key ? key.slice(0, key.lastIndexOf('/') + 1) : prefix), sort: st.s3.open?.sort || 'name' };
  if (key) readFile(p, st, o, { key, size: null, changed: 0 });
  return readFolder(p, st, o);
}
// The start of the address is a bucket; one that ends in no slash may be a file or a folder: AWS can only be asked for its files.
export async function openS3Address(address) {
  const at = placeOf(address), p = currentPlace(), st = now(); if (!at) { notify('An S3 address looks like s3://bucket/folder/file', 'error'); return; }
  if (!showing('s3')) setPage('s3'); // drawn by rerender(), a field that loses the focus asks nothing
  if (!await readMe(p, st)) { st.s3.open = { ...newFolder(at.bucket, at.prefix ?? at.key.slice(0, at.key.lastIndexOf('/') + 1)) }; rerender(st); return; }
  if (!at.key) { go(p, st, at); if (!st.read.s3) loadS3(); return; }
  const r = await ask(p, st, 's3List', { bucket: at.bucket, prefix: at.key, next: '' });
  if (r.ok && !r.files.some((f) => f.key === at.key) && r.folders.includes(`${at.key}/`)) go(p, st, { bucket: at.bucket, prefix: `${at.key}/` }); else go(p, st, at);
  if (!st.read.s3) { st.read.s3 = true; readBuckets(p, st); }
}

async function download(p, st, o, f) {
  if (f.saving) return;
  const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`; f.saving = { id, bytes: 0 }; rerender(st);
  const timer = setInterval(async () => { const r = await ask(p, st, 's3Progress', { id }); if (f.saving && r.ok && !r.over && r.bytes !== f.saving.bytes) { Object.assign(f.saving, r); rerender(st); } }, 1000);
  try {
    const r = await window.electronAPI.s3Download({ ...pageSignIn(p), bucket: o.bucket, key: f.key, name: baseName(f.key), id });
    if (r.ok && r.stopped) notify('The download was stopped'); else if (r.ok) notify(`Saved ${r.filePath}`); else if (!r.canceled) notify(`Could not download it: ${r.error}`, 'error', 8000);
  } finally { clearInterval(timer); f.saving = null; rerender(st); }
}

const inOpen = (fn) => here((p, st, d) => { const o = st.s3.open; return o ? fn(p, st, o, d) : null; });
export const s3Actions = {
  'open-s3'() { setPage('s3'); return loadS3(); },
  's3-refresh'() { return loadS3({ again: true }); },
  's3-more-buckets': here((p, st) => readBuckets(p, st, { more: true })),
  's3-go': here((p, st, d) => go(p, st, { bucket: d.bucket, prefix: d.prefix || '' })),
  's3-address'(d) { return openS3Address(d.id); },
  's3-more': inOpen((p, st, o) => readFolder(p, st, o, { more: true })),
  's3-file': inOpen((p, st, o, d) => { const f = o.files?.find((x) => x.key === d.id); return f && readFile(p, st, o, { ...f }); }),
  's3-close': inOpen((_p, st, o) => { o.file = null; rerender(st); }),
  's3-keep': inOpen((p, st, o) => { const at = `${o.bucket}/${o.prefix}`, had = p.aws.s3Places; p.aws.s3Places = had.includes(at) ? had.filter((x) => x !== at) : [...had, at]; saveDB(); rerender(st); }),
  's3-plain': inOpen((_p, st, o) => { o.plain = !o.plain; rerender(st); }),
  's3-copy': inOpen(async (_p, _st, o, d) => { const a = s3Address(o.bucket, d.id); await copyText(a); notify(`Copied ${a}`); }),
  's3-download': inOpen((p, st, o) => o.file && download(p, st, o, o.file)),
  's3-stop': inOpen((p, st, o) => o.file?.saving && ask(p, st, 's3Stop', { id: o.file.saving.id })),
};

// Typing is kept while the page is drawn again; it's asked for with Enter or on leaving the field.
export function onS3Input(el) {
  if (!el.id?.startsWith('s3-')) return false;
  const l = now().s3; if (el.type === 'text') (el.id === 's3-find' ? l : l.open).typed[el.id] = el.value;
  return true;
}
export function onS3Change(el, { enter = false } = {}) {
  const p = currentPlace(), st = now(), o = st.s3.open; if (isDrawing()) return false;
  if (el.id === 's3-find') { // filters the buckets; Enter opens what was typed
    const v = el.value.trim(); st.s3.typed = {}; st.s3.find = v;
    if (enter && v) { st.s3.find = ''; openS3Address(v); } else rerender(st);
    return true;
  }
  if (!o) return false;
  if (el.id === 's3-sort') { o.sort = el.value; rerender(st); return true; }
  if (el.id !== 's3-begins') return false;
  delete o.typed[el.id]; if (enter || el.value !== o.begins) { o.begins = el.value; readFolder(p, st, o); }
  return true;
}
