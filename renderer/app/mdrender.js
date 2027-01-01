// Markdown → HTML for the reading view and for table cells, from the same parser the editor uses, with Obsidian's
// [[links]], ==highlights==, callouts and properties. All text is escaped and only a few harmless tags pass, so a file
// from anywhere can be shown. Links and local images carry data- attributes; actions/markdown.js brings them to life.
import { markdownLanguage } from '@codemirror/lang-markdown';
import { tags as t, Tag } from '@lezer/highlight';
import { esc } from '../shared/html.js';
import { readWiki, slug, isImage, propertiesEnd } from './mdlinks.js';

const MARKED = Tag.define();
const wiki = { name: 'WikiLink', before: 'Link', parse(cx, next, pos) {
  const open = next === 33 ? pos + 1 : pos; // ![[
  if (next !== 91 && next !== 33) return -1;
  if (cx.char(open) !== 91 || cx.char(open + 1) !== 91) return -1;
  const m = /^\[\[[^[\]\n]+\]\]/.exec(cx.slice(open, cx.end)); if (!m) return -1;
  const end = open + m[0].length;
  return cx.addElement(cx.elt('WikiLink', pos, end, [cx.elt('WikiMark', pos, open + 2), cx.elt('WikiMark', end - 2, end)]));
} };
const EQUALS = { resolve: 'Highlight', mark: 'HighlightMark' };
const marked = { name: 'Highlight', after: 'Emphasis', parse(cx, next, pos) {
  if (next !== 61 || cx.char(pos + 1) !== 61 || cx.char(pos + 2) === 61) return -1;
  const before = cx.slice(pos - 1, pos), after = cx.slice(pos + 2, pos + 3);
  return cx.addDelimiter(EQUALS, pos, pos + 2, !!after && !/\s/.test(after), !!before && !/\s/.test(before));
} };
export const obsidian = { defineNodes: [{ name: 'WikiLink', style: t.link }, { name: 'WikiMark', style: t.processingInstruction }, { name: 'Highlight', style: { 'Highlight/...': MARKED } }, { name: 'HighlightMark', style: t.processingInstruction }], parseInline: [wiki, marked] };
const parser = markdownLanguage.parser.configure(obsidian);

export { propertiesEnd };

export const CALLOUT = /^\[!([\w-]+)\][+-]?[ \t]*(.*)/;
const KIND = { tip: 'good', hint: 'good', success: 'good', check: 'good', done: 'good', warning: 'warn', caution: 'warn', attention: 'warn', important: 'warn', question: 'warn', help: 'warn', faq: 'warn', danger: 'bad', error: 'bad', bug: 'bad', failure: 'bad', fail: 'bad', missing: 'bad' };
export const calloutKind = (type) => KIND[type.toLowerCase()] || 'note';
const TAGS = /^<(\/?)(b|i|em|strong|kbd|sub|sup|u|s|mark|br|small)\s*(\/?)>$/i;
const isWeb = (url) => /^https?:\/\//i.test(url);
const WRAP = { Emphasis: 'em', StrongEmphasis: 'strong', Strikethrough: 'del', Highlight: 'mark', Subscript: 'sub', Superscript: 'sup' };
const HIDDEN = new Set(['EmphasisMark', 'StrikethroughMark', 'HighlightMark', 'SubscriptMark', 'SuperscriptMark', 'CodeMark', 'LinkMark', 'QuoteMark', 'HeaderMark', 'ListMark', 'TaskMarker', 'Comment', 'CommentBlock', 'ProcessingInstruction', 'ProcessingInstructionBlock', 'LinkReference', 'LinkTitle', 'WikiMark']);

const kids = (node) => { const out = []; for (let c = node.firstChild; c; c = c.nextSibling) out.push(c); return out; };

// missing(target): whether a [[link]] leads nowhere yet. shift: where `text` starts in the file, for data-at.
// tagged: whether its tags can be pressed. around(info, code): { above, below } to draw around a code block, { instead } of it, or nothing.
// value(code): what to draw in place of a piece of code in the text, or nothing.
// site: the address of the page the text is from, when it isn't a file: links and pictures in it lead there.
function writer(text, { missing = () => false, shift = 0, site = '', around = null, value = null } = {}) {
  const cut = (n) => text.slice(n.from, n.to), refs = new Map();
  const unescape = (s) => s.replace(/\\([!-/:-@[-`{-~])/g, '$1');
  const web = (url, html) => `<a href="${esc(url)}" target="_blank" rel="noopener">${html}</a>`;
  const local = (link, html, isWiki = false, gone = false) => `<span class="md-link${gone ? ' md-missing' : ''}" role="link" tabindex="0" data-action="md-follow" data-link="${esc(link)}"${isWiki ? ' data-wiki="1"' : ''}${gone ? ' title="No such file yet: click to create it"' : ''}>${html}</span>`;
  const onSite = (url) => { if (!site || isWeb(url) || /^[a-z][a-z0-9+.-]+:/i.test(url)) return url; try { return new URL(url, site).href; } catch { return url; } };
  const to = (link, html, url = onSite(link)) => (isWeb(url) ? web(url, html) : /^[a-z][a-z0-9+.-]+:/i.test(url) ? html : local(url, html));
  const image = (link, alt, url = onSite(link)) => (isWeb(url) ? web(url, `🖼 ${esc(alt || url)}`) : /^data:|^[a-z][a-z0-9+.-]+:/i.test(url) ? esc(alt) : `<img class="md-img" data-src="${esc(url)}" alt="${esc(alt)}">`);

  function inline(node, from = node.from, end = node.to) {
    let out = '', at = from;
    for (const c of kids(node)) {
      if (c.to <= from || c.from >= end) continue;
      out += esc(text.slice(at, Math.max(at, c.from))) + one(c); at = Math.max(at, c.to);
    }
    return out + esc(text.slice(at, Math.max(at, end)));
  }
  function link(n) {
    const c = kids(n), marks = c.filter((x) => x.name === 'LinkMark'), url = c.find((x) => x.name === 'URL'), label = c.find((x) => x.name === 'LinkLabel');
    const from = marks[0].to, end = marks[1].from, words = text.slice(from, end);
    const href = url ? unescape(cut(url).replace(/^<|>$/g, '')) : refs.get((label && cut(label).length > 2 ? cut(label).slice(1, -1) : words).toLowerCase());
    if (n.name === 'Image') return href === undefined ? esc(cut(n)) : image(href, words.replace(/\|\d+(x\d+)?$/, ''));
    return href === undefined ? (marks.length === 2 ? `[${inline(n, from, end)}]` : esc(cut(n))) : to(href, inline(n, from, end));
  }
  function one(n) {
    const tag = WRAP[n.name]; if (tag) return `<${tag}>${inline(n)}</${tag}>`;
    if (HIDDEN.has(n.name)) return '';
    switch (n.name) {
      case 'InlineCode': { const c = kids(n), s = text.slice(c[0].to, c.at(-1).from).replace(/\n/g, ' '), h = value?.(s); if (h) return h; return `<code>${esc(/^ .*[^ ].* $|^ [^ ] $/.test(s) ? s.slice(1, -1) : s)}</code>`; }
      case 'Link': case 'Image': return link(n);
      case 'WikiLink': {
        const embed = cut(n)[0] === '!', inner = cut(n).slice(embed ? 3 : 2, -2), w = readWiki(inner);
        if (embed && isImage(w.target)) return `<img class="md-img" data-src="${esc(w.target)}" data-wiki="1" alt="${esc(w.target)}">`;
        return local(inner.replace(/\\\|/g, '|'), esc(w.text), true, !!w.target && missing(w.target));
      }
      case 'Autolink': return inline(n);
      case 'URL': { const u = cut(n); return /^www\./i.test(u) ? web(`https://${u}`, esc(u)) : isWeb(u) ? web(u, esc(u)) : esc(u); }
      case 'HardBreak': return '<br>';
      case 'Escape': return esc(cut(n).slice(1));
      case 'Entity': { const s = cut(n); return /^&(#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z\d]*);$/i.test(s) ? s : esc(s); }
      case 'HTMLTag': { const m = TAGS.exec(cut(n)); return m ? `<${m[2].toLowerCase() === 'br' ? '' : m[1]}${m[2].toLowerCase()}>` : `<span class="md-html">${esc(cut(n))}</span>`; }
      default: return n.firstChild ? inline(n) : esc(cut(n));
    }
  }

  const at = (n) => ` data-at="${n.from + shift}"`;
  const code = (n) => { const c = kids(n), info = c.find((x) => x.name === 'CodeInfo'), box = info && n.parent?.name === 'Document' && around?.(cut(info), c.filter((x) => x.name === 'CodeText').map(cut).join('').replace(/ \n/g, '\n')), pre = `<pre class="md-pre"${at(n)}><code${info ? ` data-lang="${esc(cut(info).split(/[\s{]/)[0])}"` : ''}>${esc(c.filter((x) => x.name === 'CodeText').map(cut).join(''))}</code></pre>`; return box?.instead ? `<div class="dv"${at(n)}>${box.instead}</div>` : box ? `<div class="nq">${box.above}${pre}${box.below}</div>` : pre; };
  function list(n, tag) {
    const items = kids(n).filter((x) => x.name === 'ListItem'), first = tag === 'ol' && parseInt(cut(items[0]), 10);
    const loose = /\n[ \t>]*\n/.test(items.map((i, k) => text.slice(k ? items[k - 1].to : i.from, i.from)).join('')) || items.some((i) => kids(i).filter((x) => x.name === 'Paragraph').length > 1);
    return `<${tag}${first > 1 ? ` start="${first}"` : ''}${at(n)}>${items.map((i) => {
      const task = kids(i).find((x) => x.name === 'Task'), mark = task && kids(task).find((x) => x.name === 'TaskMarker');
      const inner = kids(i).map((x) => (x.name === 'Paragraph' && !loose ? inline(x) : x.name === 'Task' ? `<input type="checkbox" data-action="md-task" data-pos="${mark.from + shift}"${/x/i.test(cut(mark)) ? ' checked' : ''}> ${inline(task, mark.to)}` : block(x))).join('');
      return `<li${task ? ' class="md-task"' : ''}>${inner}</li>`;
    }).join('')}</${tag}>`;
  }
  function table(n) {
    const rows = kids(n).filter((x) => x.name !== 'TableDelimiter'), rule = kids(n).find((x) => x.name === 'TableDelimiter');
    const align = cut(rule).split('|').map((s) => s.trim()).filter(Boolean).map((d) => (d.endsWith(':') ? (d[0] === ':' ? 'center' : 'right') : d[0] === ':' ? 'left' : ''));
    // An empty cell has no node: cells are counted by the bars between them.
    const cells = (r) => { const out = []; let col = 0; for (const c of kids(r)) if (c.name === 'TableCell') out[col] = inline(c); else if (c.from > r.from) col++; return align.map((a, i) => [out[i] || '', a]); };
    const line = (r, tag) => `<tr>${cells(r).map(([html, a]) => `<${tag}${a ? ` style="text-align:${a}"` : ''}>${html}</${tag}>`).join('')}</tr>`;
    return `<div class="md-table"${at(n)}><table><thead>${line(rows[0], 'th')}</thead><tbody>${rows.slice(1).map((r) => line(r, 'td')).join('')}</tbody></table></div>`;
  }
  function quote(n) {
    const c = kids(n), first = c.find((x) => x.name !== 'QuoteMark'), m = first?.name === 'Paragraph' && CALLOUT.exec(cut(first));
    if (!m) return `<blockquote${at(n)}>${c.map(block).join('')}</blockquote>`;
    const from = first.from + m[0].length, title = m[2].trim() ? inline(first, from - m[2].length, from) : esc(m[1][0].toUpperCase() + m[1].slice(1).toLowerCase()), rest = inline(first, from).trim();
    return `<div class="md-callout md-callout-${calloutKind(m[1])}"${at(n)}><div class="md-callout-title">${title}</div>${rest ? `<p>${rest}</p>` : ''}${c.slice(c.indexOf(first) + 1).map(block).join('')}</div>`;
  }
  function block(n) {
    const h = /^(?:ATX|Setext)Heading(\d)$/.exec(n.name);
    if (h) return `<h${h[1]}${at(n)} data-slug="${esc(slug(cut(n).replace(/^#+|\n[=-]+\s*$/g, '')))}">${inline(n).trim()}</h${h[1]}>`;
    if (HIDDEN.has(n.name)) return '';
    switch (n.name) {
      case 'Paragraph': return `<p${at(n)}>${inline(n)}</p>`;
      case 'Blockquote': return quote(n);
      case 'BulletList': return list(n, 'ul');
      case 'OrderedList': return list(n, 'ol');
      case 'FencedCode': case 'CodeBlock': return code(n);
      case 'HorizontalRule': return `<hr${at(n)}>`;
      case 'Table': return table(n);
      case 'HTMLBlock': return `<pre class="md-html"${at(n)}>${esc(cut(n))}</pre>`;
      default: return n.firstChild ? inline(n) : esc(cut(n));
    }
  }
  return { refs, block, inline, cut };
}

function readRefs(tree, w) {
  tree.iterate({ enter(n) { if (n.name !== 'LinkReference') return; const c = kids(n.node), l = c.find((x) => x.name === 'LinkLabel'), u = c.find((x) => x.name === 'URL'); if (l && u) { const k = w.cut(l).slice(1, -1).toLowerCase(); if (!w.refs.has(k)) w.refs.set(k, w.cut(u).replace(/^<|>$/g, '')); } } });
}
// Properties are text but for their [[links]], and the tags of a vault's note (tagged), which can be pressed.
function propertyHtml(key, values, missing, tagged) {
  const tags = tagged && /^tags?$/i.test(key), all = tags ? values.flatMap((v) => v.split(/[,\s]+/)).filter(Boolean) : values;
  if (tags) return all.map((v) => { const t = v.replace(/^["'#]+|["']+$/g, ''); return `<button class="md-tag" data-action="vault-tag" data-tag="${esc(t)}">#${esc(t)}</button>`; }).join(' ');
  const s = all.join(', '); let out = '', at = 0;
  for (const m of s.matchAll(/["']?\[\[([^[\]]+)\]\]["']?/g)) { const w = readWiki(m[1]); out += `${esc(s.slice(at, m.index))}<span class="md-link${w.target && missing(w.target) ? ' md-missing' : ''}" role="link" tabindex="0" data-action="md-follow" data-link="${esc(m[1])}" data-wiki="1">${esc(w.text)}</span>`; at = m.index + m[0].length; }
  return out + esc(s.slice(at));
}
export function propertiesHtml(text, { missing = () => false, tagged = false } = {}) {
  const rows = [];
  for (const line of text.split(/\r?\n/).slice(1)) {
    if (/^---\s*$/.test(line)) break;
    const m = /^([^\s:#][^:]*):\s*(.*)$/.exec(line);
    if (m) rows.push([m[1], m[2] && [m[2].replace(/^(["'])(.*)\1$/, '$2').replace(/^\[(?!\[)(.*)\]$/, '$1')]]); else if (rows.length && line.trim()) { const r = rows.at(-1); r[1] = [...(r[1] || []), line.trim().replace(/^- /, '')]; }
  }
  return rows.length ? `<table class="md-props"><tbody>${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${propertyHtml(k, v || [], missing, tagged)}</td></tr>`).join('')}</tbody></table>` : '';
}

export function renderMarkdown(text, opts = {}) {
  const skip = propertiesEnd(text), body = text.slice(skip).replace(/\r\n/g, ' \n'), tree = parser.parse(body), w = writer(body, { ...opts, shift: skip }); // every character keeps its place
  readRefs(tree, w);
  return (skip ? propertiesHtml(text.slice(0, skip), opts) : '') + kids(tree.topNode).map(w.block).join('\n');
}
// The text of one table cell.
export function renderCell(text, opts = {}) {
  const doc = `|a|\n|-|\n|${text.replace(/\|/g, '\\|').replace(/\n/g, ' ')}|`, tree = parser.parse(doc); let html = '';
  tree.iterate({ enter(n) { if (n.name === 'TableRow') { const c = kids(n.node).find((x) => x.name === 'TableCell'); html = c ? writer(doc, opts).inline(c) : ''; return false; } } });
  return html;
}
