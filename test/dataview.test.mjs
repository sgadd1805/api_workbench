// Dataview queries in a vault's notes: reading them (main/dataview/parse.js), what's known of a note (notes.js), the answers
// (engine.js, functions.js), the index of a vault (main/fileindex.js), and how they're shown (renderer/app/dataview.js, views/dataview.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inlineQuery, isDataview, isDataviewJs, monthShown, moveMonth, weeksOf } from '../renderer/app/dataview.js';
import { answerHtml, valueHtml } from '../renderer/app/views/dataview.js';
import { renderCell, renderMarkdown } from '../renderer/app/mdrender.js';

const require = createRequire(import.meta.url);
const { readNote } = require('../main/dataview/notes.js'), { Vault, answer } = require('../main/dataview/engine.js'), { parseQuery, parseValue } = require('../main/dataview/parse.js'), { typeOf } = require('../main/dataview/values.js'), { createIndex } = require('../main/fileindex.js');

const FILES = {
  'Books/Emma.md': '---\nauthor: "[[Austen]]"\nrating: 5\nread: 2026-11-02\ntags: [book/novel]\n---\n# Notes\nPages:: 474\n**Next Up**:: [[Persuasion]]\n- [ ] Write a review [due:: 2027-01-05]\n  - [x] Take notes ✅ 2026-11-03\n  - plain [mood:: calm]\n- [-] Lend it\n\n```\nhidden:: yes\n- [ ] not a task\n```\n',
  'Books/Dune.md': '---\nauthor: "[[Herbert]]"\nrating: 3\nread: 2026-12-20\ntags: book\naliases: [Arrakis]\n---\nSee [[Emma#Notes|the other]] and [her](../People/Austen.md).\nlength:: 21 hours\n',
  'People/Austen.md': '---\nborn: 1775-12-16\n---\n', 'Daily/2026-12-30.md': 'Read [[Dune]] `x:: 1`\n- [ ] Buy tea ^tea\n', 'Books/cover.png': '',
};
const vault = new Vault(new Map(Object.entries(FILES).filter(([p]) => p.endsWith('.md')).map(([p, t]) => [p, { note: readNote(t), size: t.length, ctime: 1.7e12, mtime: 1.75e12 }])), Object.keys(FILES));
const ask = (text, inline = false, settings) => answer(vault, 'Books/Dune.md', [{ text, inline }], settings)[0];
const show = (c) => (c.k === 'text' ? c.md : c.k === 'list' ? c.of.map(show) : c.k === 'items' ? c.of.map((i) => i.text) : c.k === 'object' ? Object.fromEntries(c.of.map(([k, x]) => [k, show(x)])) : c.text);
const rows = (text) => { const a = ask(text); assert.ok(a.ok, a.error); return a.type === 'list' ? a.rows.map((r) => [r.id, r.value].filter(Boolean).map(show)) : a.rows.map((r) => r.map(show)); };
const is = (text) => { const a = ask(text, true); return a.ok ? show(a.value) : `! ${a.error}`; };

test('TABLE: columns and their names, linked notes, sorting, limits, comments', () => {
  const a = ask('TABLE rating, author.born AS "Born", pages / 2 FROM "Books" // both\nSORT rating DESC');
  assert.deepEqual(a.heads, ['File', 'rating', 'Born', 'pages / 2']);
  assert.deepEqual(a.rows.map((r) => r.map(show)), [['Emma', '5', 'December 16, 1775', '237'], ['Dune', '3', '\\-', '\\-']]);
  assert.deepEqual(rows('TABLE WITHOUT ID file.name WHERE rating SORT read LIMIT 1'), [['Emma']]);
  assert.deepEqual(rows('table file.link where file.name = this.file.name'), [['Dune', 'Dune']]);
  assert.deepEqual(rows('LIST next-up WHERE next-up'), [['Emma', 'Persuasion']]);
});

test('FROM: folders, tags, links, and their combinations', () => {
  const from = (s) => rows(`LIST FROM ${s}`).map((r) => r[0]);
  assert.deepEqual(from('#book'), ['Dune', 'Emma']); assert.deepEqual(from('#book/novel'), ['Emma']); assert.deepEqual(from('#Boo'), []);
  assert.deepEqual(from('[[Austen]]'), ['Dune', 'Emma']); assert.deepEqual(from('[[]]'), ['2026-12-30']); assert.deepEqual(from('outgoing([[Dune]])'), ['Emma', 'Austen']);
  assert.deepEqual(from('"Books" and -#book/novel'), ['Dune']); assert.deepEqual(from('"People" or ("Daily" and !#book)'), ['2026-12-30', 'Austen']); assert.deepEqual(from('"Books/Emma"'), ['Emma']);
  assert.match(ask('LIST FROM csv("a.csv")').error, /CSV/);
});

test('GROUP BY and FLATTEN', () => {
  assert.deepEqual(rows('TABLE length(rows), rows.file.name FROM "Books" GROUP BY author'), [['Herbert', '1', ['Dune']], ['Austen', '1', ['Emma']]], 'by path: Herbert has no note');
  assert.deepEqual(ask('TABLE rows.rating GROUP BY rating > 4 AS good').heads, ['good', 'rows.rating']);
  assert.deepEqual(rows('LIST t.text FROM "Books" FLATTEN file.tasks AS t WHERE t.completed'), [['Emma', 'Take notes ✅ 2026-11-03']]);
});

test('TASK: with their notes, as a tree, by their own fields, and grouped', () => {
  const a = ask('TASK');
  assert.deepEqual(a.groups.map((g) => [show(g.key), g.count]), [['Emma', 3], ['2026-12-30', 1]]);
  assert.deepEqual(a.groups[0].items.map((i) => [i.text, i.status, i.line, i.children.map((c) => c.text)]), [['Write a review [due:: 2027-01-05]', ' ', 9, ['Take notes ✅ 2026-11-03', 'plain [mood:: calm]']], ['Lend it', '-', 12, []]]);
  assert.equal(ask('TASK WHERE completion = date(2026-11-03)').groups[0].items[0].text, 'Take notes ✅ 2026-11-03');
  assert.deepEqual(ask('TASK WHERE !checked AND !fullyCompleted GROUP BY status').groups.map((g) => g.count), [2]);
  assert.equal(ask('TASK WHERE blockId = "tea"').total, 1); assert.equal(ask('TASK WHERE rating = 5').total, 3, 'a task has its note\'s fields too');
});

test('CALENDAR, and dates in names', () => {
  assert.deepEqual(ask('CALENDAR read').days.map((d) => [d.day, show(d.note)]), [['2026-12-20', 'Dune'], ['2026-11-02', 'Emma']]);
  assert.deepEqual(ask('CALENDAR file.day').days.map((d) => d.day), ['2026-12-30']);
});

test('expressions and functions, as Dataview\'s own documentation has them', () => {
  for (const [q, r] of [['1 + 2 * 3', '7'], ['"a" + 1', 'a1'], ['"ab" * 2', 'abab'], ['this.nothing + 1', '\\-'], ['date(2026-12-30) - date(2026-12-20)', '1 week, 3 days'], ['date(2026-01-31) + dur(1 month)', 'February 28, 2026'], ['[[Emma]].rating', '5'], ['this.length + dur(3h)', '1 day'],
    ['round(16.555555, 2)', '16.56'], ['number("18 years")', '18'], ['sum([1, 2, 3])', '6'], ['average([1, 2, 6])', '3'], ['minby([1, 2, 3], (k) => 0 - k)', '3'], ['reduce([100, 20, 3], "-")', '77'], ['contains(["yes", "no"], "ye")', 'true'], ['econtains(["yes", "no"], "ye")', 'false'], ['icontains("Hello", "hELL")', 'true'], ['containsword("word", "worD")', 'true'], ['containsword("word", "Wo")', 'false'],
    ['regexmatch("a", "ba")', 'false'], ['regextest("a", "ba")', 'true'], ['regexreplace("yes", "[ys]", "a")', 'aea'], ['split("this is it!", "\\s")', ['this', 'is', 'it!']], ['substring("hello", 2, 4)', 'll'], ['truncate("Hello there!", 8)', 'Hello...'], ['padleft("hi", 5, "!")', '!!!hi'], ['default([1, null], 0)', ['1', '0']], ['choice(false, 1, 2)', '2'], ['lower(["A", "B"])', ['a', 'b']],
    ['join(map(filter([1, 2, 3], (x) => x >= 2), (x) => x * 2), " + ")', '4 + 6'], ['dateformat(date(2026-12-30), "yyyy/MM, cccc")', '2026/12, Wednesday'], ['striptime(date(2026-12-30T10:20)) = date(2026-12-30)', 'true'], ['meta([[A#B|c]]).display', 'c'], ['typeof(this.file.outlinks)', 'array'], ['any([1, 2], (x) => x > 1) and none([])', 'true'], ['unique([1, 3, 1])', ['1', '3']], ['flat([1, [2, [3]]], 5)', ['1', '2', '3']], ['this.file.aliases[0]', 'Arrakis'], ['{a: 1}.a', '1'], ['row["no such"]', '\\-'], ['display("[[a|b]] **c**")', 'b c'], ['length(this.file.inlinks)', '1']]) assert.deepEqual(is(q), r, q);
  assert.match(is('date(today)'), /\d{4}$/);
});

test('what is wrong with a query is said, and where', () => {
  for (const [q, r] of [['LIST FROM #a\nWHERE (x', /^Line 2: expected "\)", but the query ends here/], ['LISTS', /TABLE, LIST, TASK or CALENDAR/], ['LIST FROM #a FROM #b', /only one FROM/], ['TABLE a b', /WHERE, SORT.*found "b"/], ['LIST nope(1)', /no function called nope/], ['LIST WHERE lower(5)', /^WHERE: lower\(\)/], ['LIST regextest("(", "a")', /not a regular expression/], ['CALENDAR', /a field/]]) { const a = ask(q); assert.ok(!a.ok); assert.match(a.error, r, q); }
  assert.match(is('"aaaaaaaaaa" * 100000000'), /too long/); assert.match(is(`${'('.repeat(20000)}1`), /too large/);
  for (const q of ['this.constructor', 'this.file.constructor', 'this["__proto__"]', 'constructor', '"a".constructor']) assert.ok(['\\-'].includes([is(q)].flat()[0]), q);
  assert.match(is('toString()'), /no function/); assert.match(is('constructor("return 1")'), /no function/);
});

test('values in notes', () => {
  const t = (s) => { const v = parseValue(s); return Array.isArray(v) ? v.map(typeOf) : typeOf(v); };
  for (const [s, r] of [['2026-12-30', 'date'], ['2026-13-40', 'string'], ['4 hours, 2 min', 'duration'], ['3 days left', 'string'], ['[[A]], [[B|c]]', ['link', 'link']], ['1, 2, three', 'string'], ['true', 'boolean'], ['-5.5', 'number'], ['#a, "b"', ['string', 'string']], ['', 'null'], ['10:30', 'string']]) assert.deepEqual(t(s), r, s);
  const n = readNote(FILES['Books/Emma.md']);
  assert.equal(n.fields.pages, 474); assert.equal(n.fields.Pages, 474); assert.equal(n.fields.hidden, undefined); assert.equal(n.fields.due, undefined, 'a task\'s field is its own'); assert.equal(n.fields.mood, 'calm');
  assert.equal(readNote('---\na: [\n---\nb:: 1').fields.b, 1, 'properties that are no YAML'); assert.equal(readNote('---\n__proto__: {x: 1}\n---\n').fields.x, undefined);
  assert.deepEqual(readNote('a:: 1\r\na:: 2\r\n(b:: [x](y)) `[c:: 1]`').fields.a, [1, 2]);
  assert.equal(parseQuery('TABLE a,\n b FROM ""').fields.length, 2);
});

test('a line that nobody wrote, such as data in one line, does not hold up the vault', () => {
  const began = Date.now(), n = readNote(`a:: 1\n${'![a]('.repeat(20000)}\n- ${'[k:: v'.repeat(20000)}\n[[Emma]]`);
  assert.ok(Date.now() - began < 1500, `${Date.now() - began} ms`); assert.equal(n.fields.a, 1); assert.equal(n.fields.k, undefined); assert.equal(n.links.length, 1);
});

test('the settings of Dataview in the vault, and a vault followed on disk', async (t) => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'awb-dv-'))), v = path.join(d, 'v'), index = createIndex(path.join(d, 'cache')); t.after(async () => { await index.close(); fs.rmSync(d, { recursive: true, force: true }); });
  const put = (f, s) => { fs.mkdirSync(path.dirname(path.join(v, f)), { recursive: true }); fs.writeFileSync(path.join(v, f), s); };
  for (const [f, s] of Object.entries(FILES)) put(f, s);
  put('.obsidian/plugins/dataview/data.json', '{"defaultDateFormat":"yyyy-MM-dd","tableIdColumnName":"Note","renderNullAs":7}'); put('.obsidian/bookmarks.json', '{"items":[{"type":"group","items":[{"type":"file","path":"Books/Emma.md"}]}]}');
  const q = async (...texts) => { const r = await index.ask('dataview', { folder: v, vault: true, file: 'Books/Dune.md', asked: texts.map((text) => ({ text })) }); assert.ok(r.ok, r.error); return r.answers; };
  const [a, b] = await q('TABLE read, file.starred WHERE read AND file.mday = date(today)', 'LIST FROM');
  assert.deepEqual([a.heads[0], ...a.rows.map((r) => r.map(show))], ['Note', ['Dune', '2026-12-20', 'false'], ['Emma', '2026-11-02', 'true']]); assert.equal(b.ok, false);
  put('Books/Dune.md', 'read:: 2027-01-01'); assert.deepEqual((await q('LIST read WHERE read'))[0].rows.map((r) => show(r.value)), ['2027-01-01', '2026-11-02']);
});

test('how answers are shown: links that lead there, and nothing of a note as markup', () => {
  const html = (a, text = 'q') => answerHtml({ ok: true, count: true, total: 1, ...a }, text, '/v/a.md', renderCell), link = { k: 'link', path: 'a/"b".md', text: '<b>' };
  let h = html({ type: 'table', heads: ['<a>x'], rows: [[link, { k: 'text', md: '**b** <img src=x onerror=1> [[N|t]]' }, { k: 'web', url: 'javascript:1', text: 'w' }]] }, '"><script>');
  assert.ok(!/<img|<script|<a>x|javascript/.test(h) && h.includes('data-path="a/&quot;b&quot;.md"') && h.includes('<strong>b</strong>') && h.includes('&lt;b&gt;'), h);
  h = html({ type: 'task', groups: [{ key: link, count: 1, items: [{ text: 'Do [due:: 2027-01-05] (k:: only) <a title="[x:: y]">', status: 'x', path: 'n.md', line: 4, children: [] }] }] });
  assert.ok(h.includes('<b>due</b> 2027-01-05') && h.includes('<span class="dv-field">only</span>') && h.includes('data-line="5"') && h.includes('disabled checked') && !h.includes('<a '), h);
  assert.ok(answerHtml({ ok: false, error: '<u>', stopped: true }, 'q', '/a', renderCell).includes('dv-again')); assert.ok(!valueHtml({ ok: false, error: '"<u>' }, '<u>', renderCell).includes('<u>'));
});

test('in a note: blocks and pieces of code that are queries, and JavaScript left alone', () => {
  assert.ok(isDataview('dataview') && isDataview('Dataview {x}') && !isDataview('dataviewjs') && isDataviewJs('dataviewjs'));
  assert.deepEqual(['= this.a', '=1+1', '== x', '$= dv', 'a = b'].map(inlineQuery), ['this.a', '1+1', '', '', '']);
  const h = renderMarkdown('A `= this.a` and `b`\n\n```dataview\nLIST\n```\n', { value: (c) => inlineQuery(c) && `<i>${inlineQuery(c)}</i>`, around: (info, code) => (isDataview(info) ? { instead: `[${code.trim()}]` } : null) });
  assert.ok(h.includes('<i>this.a</i> and <code>b</code>') && h.includes('[LIST]') && !h.includes('<pre'), h);
});

test('a calendar\'s months', () => {
  assert.equal(moveMonth('2026-12', 1), '2027-01'); assert.equal(moveMonth('2026-01', -1), '2025-12');
  assert.deepEqual(weeksOf('2026-12')[0], [null, 1, 2, 3, 4, 5, 6]); assert.deepEqual(weeksOf('2026-12').at(-1), [28, 29, 30, 31, null, null, null]);
  const now = new Date(2026, 11, 30); assert.equal(monthShown('/a', 'q', [], now), '2026-12'); assert.equal(monthShown('/a', 'q', [{ day: '2026-03-01' }, { day: '2026-10-01' }], now), '2026-10');
});
