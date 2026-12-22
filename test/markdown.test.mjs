// Markdown files: rendering (renderer/app/mdrender.js), links between them (mdlinks.js) and tables (mdtable.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown, renderCell, propertiesEnd } from '../renderer/app/mdrender.js';
import { slug, readWiki, fromFile, findWiki, wikiName, linksIn, backlinks, headingLine } from '../renderer/app/mdlinks.js';
import { parseTable, writeTable, cellChange, changeTable } from '../renderer/app/mdtable.js';

const html = (s, o) => renderMarkdown(s, o).replace(/ data-at="\d+"/g, '');
const has = (s, ...parts) => { const h = html(s); for (const p of parts) assert.ok(h.includes(p), `${p}\nin ${h}`); };

test('blocks and inline text', () => {
  has('# A *b* `c`\n\ntext **b** ~~s~~ ==m== H~2~O\nnext', '<h1 data-slug="a-b-c">A <em>b</em> <code>c</code></h1>', '<strong>b</strong> <del>s</del> <mark>m</mark> H<sub>2</sub>O\nnext');
  has('T\n===', '<h1 data-slug="t">T</h1>');
  assert.equal(html('- a\n- b\n  1. c'), '<ul><li>a</li><li>b<ol><li>c</li></ol></li></ul>');
  assert.equal(html('3. a\n\n4. b'), '<ol start="3"><li><p>a</p></li><li><p>b</p></li></ol>');
  assert.equal(html('- [x] d\n- [ ] o'), '<ul><li class="md-task"><input type="checkbox" data-action="md-task" data-pos="2" checked>  d</li><li class="md-task"><input type="checkbox" data-action="md-task" data-pos="10">  o</li></ul>');
  has('```js\nif (a < b) {}\n```', '<pre class="md-pre"><code data-lang="js">if (a &lt; b) {}</code></pre>');
  has('> ```\n> a\n> b\n> ```', '<code>a\nb</code>');
  has('| a | b | c |\n|---|:-:|--:|\n| x \\| y |  | **z** |', '<th style="text-align:center">b</th>', '<td>x | y</td><td style="text-align:center"></td><td style="text-align:right"><strong>z</strong></td>');
  has('> [!warning] Mind *this*\n> body', '<div class="md-callout md-callout-warn"><div class="md-callout-title">Mind <em>this</em></div><p>body</p></div>');
  has('> [!note]\n> body', '<div class="md-callout-title">Note</div><p>body</p>');
  has('a  \nb\\\nc', 'a<br>b<br>c'); has('\\*a\\* &copy;', '*a* &copy;');
  has('---\ntitle: "X"\ntags:\n  - a\n  - b\n---\n# H', '<tr><th>title</th><td>X</td></tr><tr><th>tags</th><td>a, b</td></tr>', '<h1');
  assert.equal(propertiesEnd('---\n---\nx'), 8); assert.equal(propertiesEnd('---\nno end'), 0); assert.equal(propertiesEnd('a\n---\n---\n'), 0);
});

test('places survive properties and Windows line ends', () => {
  const s = '---\r\na: 1\r\n---\r\n# H\r\n\r\n- [ ] t\r\n', h = renderMarkdown(s);
  assert.ok(h.includes(`<h1 data-at="${s.indexOf('# H')}"`), h); assert.ok(h.includes(`data-pos="${s.indexOf('[ ]')}"`), h);
});

test('links and images', () => {
  has('[a *b*](https://x.y/?a=1&b=2) <https://z.q> www.w.w', '<a href="https://x.y/?a=1&amp;b=2" target="_blank" rel="noopener">a <em>b</em></a>', '>https://z.q</a>', 'href="https://www.w.w"');
  has('[a](my%20note.md#p)', 'data-action="md-follow" data-link="my%20note.md#p">a</span>');
  has('[r] and [x][r] [none]\n\n[r]: other.md', 'data-link="other.md">r</span>', 'data-link="other.md">x</span>', ' [none]');
  has('![pic](a.png) ![w](https://x/y.png) ![[b c.png]]', '<img class="md-img" data-src="a.png" alt="pic">', '<a href="https://x/y.png"', 'data-src="b c.png" data-wiki="1"');
  const h = html('[[Note#Part|shown]] [[Gone]] `[[code]]`', { missing: (t) => t === 'Gone' });
  assert.ok(h.includes('data-link="Note#Part|shown" data-wiki="1">shown</span>') && h.includes('class="md-link md-missing"') && h.includes('<code>[[code]]</code>'), h);
});

test('nothing in a file can become markup or script', () => {
  for (const s of ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>', 'a <b onclick="x">q</b>', '[a](javascript:alert(1))', '![a](javascript:alert(1))', '[a](data:text/html,x)', '<javascript:alert(1)>', '[[a" onclick="x]]', '![[a"onerror="x.png]]', '[a](x"onclick="y)', '```"><img src=x>\nq\n```', '---\n<img>: <script>\n---\n', '|<img src=x>|\n|-|\n|<script>|', '# <iframe>', '> [!<b>] x', '<div onclick=x>\n<script>']) {
    const h = html(s);
    assert.ok(!/<(script|iframe|div onclick|img src|b onclick)/i.test(h) && !/href="(javascript|data)/i.test(h), `${s} → ${h}`);
    for (const tag of h.match(/<[^>]*>/g) || []) assert.ok(!/\son\w+=/i.test(tag.replace(/"[^"]*"/g, '""')), `${s} → ${tag}`);
  }
});

test('finding what a link means', () => {
  const names = ['index.md', 'docs/Limits.md', 'docs/deep/Limits.md', 'docs/a.md', 'img/p.png', 'Other/a.md'];
  assert.equal(findWiki(names, 'index.md', 'limits'), 'docs/Limits.md'); assert.equal(findWiki(names, 'docs/deep/x.md', 'Limits'), 'docs/deep/Limits.md');
  assert.equal(findWiki(names, 'index.md', 'deep/limits'), 'docs/deep/Limits.md'); assert.equal(findWiki(names, 'index.md', 'p.png'), 'img/p.png');
  assert.equal(findWiki(names, 'index.md', 'imits'), ''); assert.equal(findWiki(names, 'index.md', ''), 'index.md');
  assert.equal(wikiName(names, 'index.md', 'docs/Limits.md'), 'Limits'); assert.equal(wikiName(names, 'index.md', 'docs/deep/Limits.md'), 'docs/deep/Limits');
  assert.equal(fromFile('docs/a.md', '../img/p.png'), 'img/p.png'); assert.equal(fromFile('docs/a.md', '/index.md'), 'index.md'); assert.equal(fromFile('a.md', '../x'), null);
  assert.deepEqual(readWiki('A#B'), { target: 'A', heading: 'B', text: 'A › B' }); assert.equal(slug('What’s new? (v2)'), 'whats-new-v2');
  assert.deepEqual(linksIn('see [[A|x]] and [b](../c%20d.md#e) `[[no]]` [w](https://x) [q](a(1).md)').map((l) => [l.target, l.heading]), [['A', ''], ['../c d.md', 'e'], ['a(1).md', '']]);
  const found = [{ path: 'docs/a.md', lines: [{ line: 1, text: 'x [[Limits]]' }, { line: 2, text: 'Limits [[a]]' }] }, { path: 'docs/deep/b.md', lines: [{ line: 3, text: '[[Limits]]' }] }, { path: 'index.md', lines: [{ line: 4, text: '[l](docs/Limits.md)' }] }];
  assert.deepEqual(backlinks(names, 'docs/Limits.md', found).map((f) => [f.path, f.lines.map((l) => l.line)]), [['docs/a.md', [1]], ['index.md', [4]]]);
  assert.equal(headingLine('a\n```\n# Part\n```\n## The *Part* #\n', 'the-part'), 5); assert.equal(headingLine('# X', 'y'), 0);
});

const T = '| a | b |\n|---|:-:|\n| x \\| y ||\n| z |';
const after = (text, c) => text.slice(0, c.from) + c.insert + text.slice(c.to);
test('tables: one cell changes only its own text', () => {
  const t = parseTable(T);
  assert.deepEqual([t.align, t.rows.map((r) => r.map((c) => c.text))], [['', 'center'], [['a', 'b'], ['x | y', ''], ['z', '']]]);
  assert.equal(after(T, cellChange(T, 1, 0, 'q | r')), T.replace('x \\| y', 'q \\| r'));
  assert.equal(after(T, cellChange(T, 1, 1, 'new')), T.replace('||\n', '| new |\n'));
  assert.equal(after(T, cellChange(T, 2, 1, 'n\nm')), T.replace('| z |', '| z | n<br>m |'));
  assert.equal(cellChange(T, 0, 0, ' a '), null);
  assert.equal(after('a | b\n-|-\nc | d', cellChange('a | b\n-|-\nc | d', 1, 1, 'e')), 'a | b\n-|-\nc | e');
  const crlf = '| a |\r\n|---|\r\n| b |\r'; assert.equal(after(crlf, cellChange(crlf, 1, 0, 'c')), '| a |\r\n|---|\r\n| c |\r');
  for (const s of ['| a |  |\n|--|--|\n|  | b |', '|a|b|\n|-|-|\n|||']) for (let r = 0; r < 2; r++) for (let c = 0; c < 2; c++) assert.equal(parseTable(after(s, cellChange(s, r, c, 'NEW'))).rows[r][c].text, 'NEW', `${s} ${r},${c}`);
});

test('tables: rows, columns, alignment, sorting', () => {
  assert.equal(writeTable(parseTable(T)), '| a      |  b  |\n| ------ | :-: |\n| x \\| y |     |\n| z      |     |');
  const grid = (s) => parseTable(s).rows.map((r) => r.map((c) => c.text).join()).join('/');
  const s = '| n | v |\n|---|---|\n| b10 | 1 |\n| b9 | 2 |';
  assert.equal(grid(changeTable(s, 'add-row', 2)), 'n,v/b10,1/,/b9,2'); assert.equal(grid(changeTable(s, 'delete-row', 1)), 'n,v/b9,2'); assert.equal(changeTable(s, 'delete-row', 0), s);
  assert.equal(grid(changeTable(s, 'add-column', 1)), 'n,,v/b10,,1/b9,,2'); assert.equal(grid(changeTable(s, 'delete-column', 0)), 'v/1/2');
  assert.equal(grid(changeTable(s, 'move-column', 0, 1)), 'v,n/1,b10/2,b9'); assert.equal(grid(changeTable(s, 'move-row', 1, 2)), 'n,v/b9,2/b10,1');
  assert.equal(grid(changeTable(s, 'sort', 0, 1)), 'n,v/b9,2/b10,1'); assert.deepEqual(parseTable(changeTable(s, 'align', 1, 'right')).align, ['', 'right']);
});

test('a cell on its own', () => {
  assert.equal(renderCell('**a** | `b`'), '<strong>a</strong> | <code>b</code>'); assert.equal(renderCell('a<br>b'), 'a<br>b'); assert.equal(renderCell(''), ''); assert.equal(renderCell('# x'), '# x');
});
