// HTML that someone else wrote (Rally's descriptions and comments) → HTML that is safe to show: only the tags below, without any
// attribute but a link's address. Everything else is dropped, and its text kept.
import { esc } from '../shared/html.js';

const KEEP = new Set(['p', 'div', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'sub', 'sup', 'a']);
const SINGLE = new Set(['br', 'hr']), HIDDEN = /<(script|style|title|template|noscript|iframe|object|svg|math)\b[\s\S]*?(?:<\/\1\s*>|$)/gi;
// Characters written as &name; stay as they are; everything else that could start a tag doesn't.
const plain = (t) => esc(t).replace(/&amp;(#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z\d]{1,30});/gi, '&$1;');
const decode = (t) => t.replace(/&#(\d+);|&#x([\da-f]+);/gi, (_m, d, h) => { const n = d ? +d : parseInt(h, 16); return n <= 0x10ffff ? String.fromCodePoint(n) : ''; }).replace(/&amp;/gi, '&').replace(/&quot;/gi, '"');
const attr = (tag, name) => { const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag); return m ? decode(m[1] ?? m[2] ?? m[3]) : ''; };
function address(text, site) { try { const u = new URL(text.trim(), site || undefined); return ['http:', 'https:', 'mailto:'].includes(u.protocol) ? u.href : ''; } catch { return ''; } }

// site: what relative links count from
export function cleanHtml(html, { site = '' } = {}) {
  const open = []; let out = '';
  const src = String(html || '').replace(/<!--[\s\S]*?(?:-->|$)/g, '').replace(HIDDEN, '');
  for (const [part] of src.matchAll(/<\/?[a-z](?:"[^"]*"|'[^']*'|[^>"'])*>|[^<]+|</gi)) {
    const m = /^<(\/?)([a-z][a-z\d]*)/i.exec(part);
    if (!m || !part.endsWith('>')) { out += plain(part); continue; }
    const name = m[2].toLowerCase();
    if (name === 'img') { const at = address(attr(part, 'src'), site); if (at) out += `<a href="${esc(at)}" target="_blank" rel="noopener">${esc(attr(part, 'alt') || 'Picture')}</a>`; continue; }
    if (!KEEP.has(name)) continue;
    if (SINGLE.has(name)) { out += `<${name}>`; continue; }
    if (m[1]) { if (open.includes(name)) { let last; do { last = open.pop(); out += `</${last}>`; } while (last !== name); } continue; }
    if (name === 'a') { const at = address(attr(part, 'href'), site); if (!at || open.includes('a')) continue; out += `<a href="${esc(at)}" title="${esc(at)}" target="_blank" rel="noopener">`; } else out += `<${name}>`;
    open.push(name);
  }
  return out + open.reverse().map((n) => `</${n}>`).join('');
}
export const hasText = (html) => /<img\b/i.test(html || '') || !!String(html || '').replace(/<[^>]*>|&nbsp;|\s/gi, '');
// The same HTML as plain text, a line for each paragraph and list item
const SIGNS = { nbsp: ' ', lt: '<', gt: '>', apos: "'", ndash: '–', mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”' };
export function plainText(html) {
  const src = String(html || '').replace(/<!--[\s\S]*?(?:-->|$)/g, '').replace(HIDDEN, '').replace(/\s+/g, ' ')
    .replace(/<li\b[^>]*>/gi, '\n- ').replace(/<br\b[^>]*>|<\/?(?:p|div|ul|ol|li|h[1-6]|tr|table|pre|blockquote)\b[^>]*>/gi, '\n').replace(/<\/t[dh]\s*>/gi, ' | ').replace(/<\/?[a-z](?:"[^"]*"|'[^']*'|[^>"'])*>/gi, '').replace(/\n- [\s]*\n+\s*(?!- )/g, '\n- ');
  return decode(src.replace(/&([a-z]+);/gi, (m, n) => SIGNS[n.toLowerCase()] ?? m)).split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => l && l !== '-').join('\n');
}
