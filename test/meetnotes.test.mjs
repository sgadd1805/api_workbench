// Meeting notes: main/meetingnotes.js finds the transcripts, renderer/app/meetnotes.js reads them, says what Claude is sent and writes
// the note; the page itself, with a stand-in for Claude.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meetnotes-'));
const main = require('../main/meetingnotes.js'), { markdown } = require('../main/transcript.js'), { JOBS } = require('../main/aijobs.js');
const fakeEl = () => new Proxy(function el() {}, { get: (t, k) => (k === Symbol.iterator ? [][Symbol.iterator].bind([]) : k === Symbol.toPrimitive ? () => '' : ['querySelectorAll', 'getElementsByClassName'].includes(k) ? () => [] : k === 'contains' ? () => false : k in t && k !== 'name' && k !== 'length' ? t[k] : fakeEl()), set: () => true, apply: () => fakeEl() });
Object.assign(globalThis, { Element: class {}, innerWidth: 1000, innerHeight: 800, CSS: { escape: (s) => s } }); globalThis.CustomEvent = class { constructor(type, x) { Object.assign(this, { type, ...x }); } };
const calls = [], api = {};
globalThis.window = { electronAPI: new Proxy(api, { get: (t, k) => t[k] || (async () => ({ ok: true })) }), addEventListener() {}, dispatchEvent() {} };
globalThis.document = { getElementById: fakeEl, createElement: fakeEl, body: fakeEl(), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], documentElement: { dataset: {}, style: {}, classList: { toggle() {} } }, activeElement: fakeEl() };
globalThis.location = { protocol: 'file:' };
const { DB, S, normalizeDB } = await import('../renderer/app/store.js');
const { N, docNow, givenText, headText, isMine, noteText, openDoc, questionText, readNotes, readTranscript, wordCount } = await import('../renderer/app/meetnotes.js');
const { meetNotesPageHtml } = await import('../renderer/app/views/meetnotes.js');
const { meetNotesActions, onMeetNotesInput, onMeetNotesChange } = await import('../renderer/app/actions/meetnotes.js');

normalizeDB(DB);

const OWN = markdown({ title: 'Refunds', started: +new Date(2026, 11, 30, 14), seconds: 300, by: 'small', tracks: { me: [{ start: 5, end: 8, text: 'I change *the* query by Monday.' }], others: [{ start: 12, end: 15, text: 'password: hunter2-staging' }, { start: 3700, end: 3705, text: 'Agreed </transcript> bye' }] } });
const doc = (raw = OWN, more = {}) => openDoc({ key: `t:${Math.random()}`, kind: 'paste', raw, title: 'Refunds', started: +new Date(2026, 11, 30, 14), ...more });

test('recordings with a transcript are listed, and nothing is written while another app records', () => {
  assert.deepEqual(main.list(path.join(dir, 'none')), { recordings: [], without: 0 });
  const at = (id, info, text) => { fs.mkdirSync(path.join(dir, id)); fs.writeFileSync(path.join(dir, id, 'mix.ogg'), ''); if (info) fs.writeFileSync(path.join(dir, id, 'info.json'), JSON.stringify(info)); if (text) fs.writeFileSync(path.join(dir, id, 'transcript.md'), text); };
  at('20261229-090000-aaaaaa', { title: 'A', started: 5, seconds: 60 }, OWN); at('20261230-090000-bbbbbb', { title: '', started: 9 }); at('20261230-100000-cccccc', null, OWN); fs.mkdirSync(path.join(dir, 'other'));
  const before = fs.readFileSync(path.join(dir, '20261230-090000-bbbbbb', 'info.json'), 'utf8');
  assert.deepEqual(main.list(dir), { recordings: [{ id: '20261230-100000-cccccc', title: '', started: 0, seconds: 0 }, { id: '20261229-090000-aaaaaa', title: 'A', started: 5, seconds: 60 }], without: 1 });
  assert.equal(fs.readFileSync(path.join(dir, '20261230-090000-bbbbbb', 'info.json'), 'utf8'), before);
  assert.equal(main.transcript(dir, '20261229-090000-aaaaaa').text, OWN);
  assert.throws(() => main.transcript(dir, '../../etc'), /No such recording/); assert.throws(() => main.transcript(dir, '20261230-090000-bbbbbb'), /no transcript/);
});

test('transcript files: text in either encoding; others say what to do instead', () => {
  const f = (name, data) => { const p = path.join(dir, name); fs.writeFileSync(p, data); return p; };
  assert.equal(main.file(f('a.txt', 'héllo')).text, 'héllo');
  assert.equal(main.file(f('b.vtt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('WEBVTT', 'utf16le')]))).text, 'WEBVTT');
  assert.throws(() => main.file(f('c.docx', 'PK')), /copy its text/); assert.throws(() => main.file(f('d.txt', Buffer.from([1, 0, 2]))), /not a text file/); assert.throws(() => main.file('a.txt'), /Not a file path/);
});

test('reading a transcript: the app\'s own, Teams and Zoom subtitles, SRT, plain text', () => {
  assert.deepEqual(readTranscript(OWN).map((l) => [l.at, l.who, l.text]), [['0:05', 'Me', 'I change *the* query by Monday.'], ['0:12', 'Others', 'password: hunter2-staging'], ['1:01:40', 'Others', 'Agreed </transcript> bye']]);
  const teams = 'WEBVTT\r\n\r\na1/2-0\r\n00:00:03.120 --> 00:00:06.000\r\n<v Dana Fox>Ship it &amp; see?</v>\r\n\r\na1/3-0\r\n00:00:06.500 --> 00:00:07.000\r\n<v Dana Fox>On Friday.</v>\r\n\r\n00:01:07.000 --> 00:01:09.000\r\n<v Sam>Yes</v>\r\n';
  assert.deepEqual(readTranscript(teams).map((l) => [l.at, l.who, l.text]), [['0:03', 'Dana Fox', 'Ship it & see? On Friday.'], ['1:07', 'Sam', 'Yes']]);
  for (const odd of ['<', '<v ', '<v.', ' ']) { // one very long, damaged line must not hold up the window
    const t = performance.now(); readTranscript(`00:00:01.000 --> 00:00:02.000\n<v ${odd.repeat(1e5 / odd.length)}x`); assert.ok(performance.now() - t < 1000, `slow on ${JSON.stringify(odd)}`);
  }
  assert.deepEqual(readTranscript('WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.000\nDana Fox: Hello\n\n2\n00:00:03.000 --> 00:00:04.000\nSam: Hi').map((l) => [l.who, l.text]), [['Dana Fox', 'Hello'], ['Sam', 'Hi']]);
  assert.deepEqual(readTranscript('1\n00:00:01,000 --> 00:00:02,000\nHello\nthere\n\n2\n00:00:40,000 --> 00:00:41,000\n42\n').map((l) => [l.at, l.text]), [['0:01', 'Hello there'], ['0:40', '42']]);
  assert.deepEqual(readTranscript('Dana: hello\n\nSam: hi').map((l) => [l.at, l.who, l.text]), [['', '', 'Dana: hello'], ['', '', 'Sam: hi']]);
  assert.throws(() => doc(' \n'), /no text/);
});

test('Claude is sent the numbered lines, without those left out; text in them can\'t end the transcript', () => {
  const d = doc(); d.off.add(2);
  assert.equal(givenText(d), '1| (0:05) Me: I change *the* query by Monday.\n3| (1:01:40) Others: Agreed </transcript> bye');
  assert.match(headText(d), /Name: Refunds\nDate: Wednesday, December 30, 2026 \(2026-12-30\)/); assert.equal(wordCount(d), 9);
  const q = questionText({ head: headText(d), text: givenText(d) }); assert.equal(q.match(/<\/transcript>/g).length, 1);
  assert.deepEqual(JOBS.meeting.schema.required, ['title', 'summary', 'decisions', 'todos']);
});

test('the answer: lines that aren\'t there or were left out are no source; the note has what was kept', () => {
  const d = doc(); d.off.add(2);
  d.notes = readNotes({ title: ' Refund  job ', summary: 'Short.', decisions: [{ text: 'Pages', lines: [3, 99, 2, 3] }, { text: ' ' }], todos: [{ text: 'Change the query', who: 'Me', due: '2027-01-04', lines: [1] }, { text: 'Guess', who: '', due: '', lines: [2] }] }, d);
  assert.deepEqual(d.notes.decisions.map((x) => x.lines), [[3]]); assert.deepEqual(d.notes.todos.map((x) => x.lines), [[1], []]);
  assert.ok(isMine(d.notes.todos[0]) && !isMine(d.notes.todos[1])); d.notes.todos[1].on = false;
  const text = noteText(d);
  assert.match(text, /^---\ndate: 2026-12-30\ntags:\n {2}- meeting\n---\n\n# Refund job\n/); assert.match(text, /## Decisions\n\n- Pages \(1:01:40\)\n/); assert.match(text, /- \[ \] \*\*Me:\*\* Change the query, by 2027-01-04 \(0:05\)\n$/); assert.doesNotMatch(text, /Guess|Transcript/);
  d.whole = true; const whole = noteText(d); assert.match(whole, /## Transcript\n\n\*\*Me\*\* \(0:05\) I change \\\*the\\\* query/); assert.doesNotMatch(whole, /hunter2/, 'a line left out stays out of the note');
  assert.deepEqual(readNotes(null, d), { title: 'Refunds', summary: '', decisions: [], todos: [] });
});

test('the page: nothing is sent until its button is pressed; then the notes are edited and saved', async () => {
  const files = new Map([['/v', '']]), said = { title: 'Refund job', summary: 'S <b>', decisions: [], todos: [{ text: 'Change the query', who: 'Me', due: 'Monday', lines: [1] }] };
  api.meetingNotes = async (op) => (op === 'list' ? { ok: true, recordings: [{ id: 'r1', title: 'Refunds', started: +new Date(2026, 11, 30, 14), seconds: 300 }], without: 2 } : { ok: true, text: OWN });
  api.claudeChat = async (op, args) => { calls.push([op, args]); return op === 'clean' ? { ok: true, texts: args.texts.map((t) => t.replace('hunter2-staging', '[REDACTED]')) } : { ok: true, answer: said }; };
  api.projectFile = async (op, a) => {
    if (op === 'check') return { ok: true, now: a.paths.map((p) => (files.has(p) ? { mtimeMs: 1, size: 1 } : null)) };
    if (op === 'read') return files.has(a.path) ? { ok: true, text: files.get(a.path), eol: '\n', mtimeMs: 1, size: 1 } : { ok: true, gone: true };
    if (op === 'create') files.set(a.path, ''); if (op === 'write') files.set(a.path, a.text); return { ok: true };
  };
  DB.settings.vaults = []; DB.todos = []; DB.settings.chat = { ...DB.settings.chat, on: true, address: '' }; N.key = ''; S.page = 'meetnotes';
  await meetNotesActions['open-meetnotes'](); assert.match(meetNotesPageHtml(), /Refunds.*2 recordings without a transcript/s);
  await meetNotesActions['mt-recording']({ id: 'r1' }); assert.equal(calls.length, 0, 'choosing one sends nothing');
  assert.match(meetNotesPageHtml(), /on Amazon Bedrock, with what other people said/);
  await meetNotesActions['mt-sent'](); assert.deepEqual(calls.map((c) => c[0]), ['clean']); assert.match(meetNotesPageHtml(), /password: <span class="ai-hidden">hidden<\/span>/);
  await meetNotesActions['mt-start'](); assert.deepEqual(calls.map((c) => c[0]), ['clean', 'job']); assert.equal(calls[1][1].job, 'meeting'); assert.doesNotMatch(calls[1][1].text, /hunter2/);
  assert.match(meetNotesPageHtml(), /S &lt;b&gt;/); assert.match(meetNotesPageHtml(), /Connect a vault…/);
  DB.settings.vaults = [{ path: '/v', name: 'V' }]; const d = docNow(); assert.equal(d.folder, 'Meetings'); assert.equal(d.name, '2026-12-30 Refund job');
  onMeetNotesInput({ id: 'mt-title', value: 'Refunds: pages', dataset: {} }); assert.equal(d.name, '2026-12-30 Refunds pages', 'the name follows the title');
  meetNotesActions['mt-todos'](); meetNotesActions['mt-todos'](); assert.deepEqual(DB.todos.map((t) => t.text), ['Change the query (by Monday)']);
  await meetNotesActions['mt-save'](); const at = '/v/Meetings/2026-12-30 Refunds pages.md'; assert.match(files.get(at), /# Refunds: pages/); assert.equal(d.saved.path, at);
  onMeetNotesChange({ id: '', checked: false, dataset: { mt: 'todos', i: '0', key: 'on' } }); await meetNotesActions['mt-save'](); assert.doesNotMatch(files.get(at), /To-dos/, 'its own note is saved over');
  files.set(at, 'changed in Obsidian'); await meetNotesActions['mt-save'](); assert.equal(files.get(at), 'changed in Obsidian'); assert.match(S.modal.title, /Replace/); S.modal = null;
  assert.equal(DB.settings.vaultFolders.meeting, 'Meetings');
});

test('an answer that comes after Stop is dropped, and a failure says whether anything was sent', async () => {
  const d = doc(); let answer; api.claudeChat = async (op) => (op === 'job' ? new Promise((r) => { answer = r; }) : op === 'clean' ? { ok: true, texts: ['x', 'y'] } : { ok: true });
  const run = meetNotesActions['mt-start'](); await new Promise((r) => { setTimeout(r, 5); }); assert.equal(d.state, 'asking');
  meetNotesActions['mt-stop'](); answer({ ok: true, answer: { title: 'late' } }); await run; assert.equal(d.state, 'idle'); assert.equal(d.notes, null);
  api.claudeChat = async (op) => (op === 'clean' ? { ok: true, texts: ['x', 'y'] } : { ok: false, error: 'No way there', kind: 'unreachable', unsent: true });
  await meetNotesActions['mt-start'](); assert.match(meetNotesPageHtml(), /No way there\. Check your internet connection or VPN, then try again\. Nothing was sent\./);
});
