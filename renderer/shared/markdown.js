// Small, safe Markdown subset for API descriptions and Claude's answers: paragraphs, - / * / 1. lists, tables, ``` code blocks,
// `code`, **bold**, *italic* / _italic_, [text](http…) links (opened in the system browser).
// links: false shows a link's address as text, for writing that strangers could have steered.
// Everything is escaped first, so description text can't inject markup.
import { esc } from './html.js';

function inline(s, links) {
  return s
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^\w*])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>')
    .replace(/(^|\W)_([^_\s][^_]*)_(?=\W|$)/g, '$1<i>$2</i>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, links ? '<a href="$2" target="_blank" rel="noopener">$1</a>' : '$1 ($2)');
}

const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
const isRule = (line) => /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/.test(line || '');

export function markdown(text, { links = true } = {}) {
  const inl = (s) => inline(s, links);
  const blocks = [];
  const lines = esc(text || '').replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (/^```/.test(line)) {
      const code = [];
      for (i++; i < lines.length && !/^```/.test(lines[i]); i++) code.push(lines[i]);
      i++;
      blocks.push(`<pre class="md-code">${code.join('\n')}</pre>`);
    } else if (line.includes('|') && isRule(lines[i + 1])) {
      const right = cells(lines[i + 1]).map((c) => /^-+:$/.test(c)), row = (l, tag) => `<tr>${cells(l).map((c, n) => `<${tag}${right[n] ? ' class="num"' : ''}>${inl(c)}</${tag}>`).join('')}</tr>`, rows = [];
      for (i += 2; i < lines.length && lines[i].includes('|'); i++) rows.push(row(lines[i], 'td'));
      blocks.push(`<table class="md-table"><thead>${row(line, 'th')}</thead><tbody>${rows.join('')}</tbody></table>`);
    } else if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line), items = [];
      for (; i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i]); i++) items.push(`<li>${inl(lines[i].replace(/^\s*([-*]|\d+\.)\s+/, ''))}</li>`);
      blocks.push(ordered ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`);
    } else if (/^#{1,6}\s/.test(line)) {
      blocks.push(`<p><b>${inl(line.replace(/^#+\s*/, ''))}</b></p>`); i++;
    } else if (!line.trim()) i++;
    else {
      const para = [];
      for (; i < lines.length && lines[i].trim() && !/^```|^\s*([-*]|\d+\.)\s+|^#{1,6}\s/.test(lines[i]) && !(lines[i].includes('|') && isRule(lines[i + 1])); i++) para.push(lines[i]);
      blocks.push(`<p>${inl(para.join(' '))}</p>`);
    }
  }
  return blocks.join('');
}
