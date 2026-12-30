// Links between Markdown files: [[wiki links]] as Obsidian writes them and ordinary relative ones. No DOM, no packages.
// Paths here are from the project's code folder, with "/".
import { baseName, dirName } from './files.js';

export const isMarkdown = (path) => /\.(md|markdown)$/i.test(path);
export const isImage = (path) => /\.(png|jpe?g|gif|webp|bmp|ico)$/i.test(path);
// The properties at the top, between two lines of ---. → how many characters they take, 0 without any
export const propertiesEnd = (text) => /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(text)?.[0].length || 0;
export const stem = (path) => baseName(path).replace(/\.(md|markdown)$/i, '');

// What GitHub and most others make of a heading for "#links".
export const slug = (heading) => heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');

// 'Note#Heading|shown' (inside the brackets) → { target, heading, text }
export function readWiki(inner) {
  const s = inner.replace(/\\\|/g, '|'), bar = s.indexOf('|'), link = (bar < 0 ? s : s.slice(0, bar)).trim(), hash = link.indexOf('#');
  const target = (hash < 0 ? link : link.slice(0, hash)).trim(), heading = hash < 0 ? '' : link.slice(hash + 1).trim();
  return { target, heading, text: (bar < 0 ? '' : s.slice(bar + 1).trim()) || (target && heading ? `${target} › ${heading}` : target || heading) };
}
// 'my%20note.md#part' → { target, heading }
export function readHref(href) {
  const plain = (s) => { try { return decodeURIComponent(s); } catch { return s; } }, hash = href.indexOf('#');
  return { target: plain((hash < 0 ? href : href.slice(0, hash)).split('?')[0]), heading: hash < 0 ? '' : plain(href.slice(hash + 1)) };
}

// '../a/./b' seen from a file → the path, or null when it leaves the folder. A leading "/" starts at the folder.
export function fromFile(file, target) {
  const parts = target[0] === '/' ? [] : dirName(file).split('/').filter(Boolean);
  for (const p of target.replace(/\\/g, '/').split('/')) { if (!p || p === '.') continue; if (p !== '..') parts.push(p); else if (!parts.length) return null; else parts.pop(); }
  return parts.join('/');
}

// The file a [[target]] in `file` means, out of `names`, or ''. A path fits its end; of several, the one in the same
// folder wins, then the one nearest the top.
export function findWiki(names, file, target) {
  if (!target) return file;
  const want = target.replace(/\\/g, '/').replace(/^\.?\//, '').toLowerCase(), wants = [want, `${want}.md`, `${want}.markdown`], here = dirName(file);
  let best = '', rank = Infinity;
  for (const n of names) {
    const l = n.toLowerCase(); if (!wants.some((w) => l === w || l.endsWith(`/${w}`))) continue;
    const r = (dirName(n) === here ? 0 : 1e6) + n.split('/').length * 1000 + n.length;
    if (r < rank || (r === rank && n < best)) { best = n; rank = r; }
  }
  return best;
}
// What to write between [[ ]] for a file: its name, or its path when the name alone would mean another one.
export const wikiName = (names, file, path) => { const short = isMarkdown(path) ? stem(path) : baseName(path); return findWiki(names, file, short) === path ? short : path.replace(/\.md$/i, ''); };

// The links in one line of text → [{ at, length, wiki, target, heading }]
export function linksIn(line) {
  const out = [], text = line.replace(/(`+)(?!`)[^`]*?\1(?!`)/g, (s) => ' '.repeat(s.length)); // not in code
  for (const m of text.matchAll(/\[\[([^[\]]+)\]\]/g)) { const { target, heading } = readWiki(m[1]); out.push({ at: m.index, length: m[0].length, wiki: true, target, heading }); }
  for (const m of text.matchAll(/\]\(\s*(?:<([^>]+)>|([^\s()]+(?:\([^\s()]*\)[^\s()]*)*))/g)) {
    const href = m[1] || m[2]; if (/^[a-z][a-z0-9+.-]+:|^#/i.test(href)) continue;
    out.push({ at: m.index + 2, length: m[0].length - 2, wiki: false, ...readHref(href) });
  }
  return out.sort((a, b) => a.at - b.at);
}
export const pointsTo = (names, file, link) => (link.wiki ? link.target && findWiki(names, file, link.target) : fromFile(file, link.target)) || '';

// found: [{ path, lines: [{ line, text }] }] → the same with only the lines that link to `file`
export function backlinks(names, file, found) {
  return found.filter((f) => f.path !== file).map((f) => ({ path: f.path, lines: f.lines.map((l) => ({ ...l, link: linksIn(l.text).find((x) => pointsTo(names, f.path, x) === file) })).filter((l) => l.link) })).filter((f) => f.lines.length);
}

// The line (from 1) of a heading given as its text or slug, or 0. "#A#B" means B.
export function headingLine(text, heading) {
  const want = heading.split('#').pop().trim(), s = slug(want); let fence = '', n = 0;
  for (const line of text.split('\n')) {
    n++;
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (f) { if (!fence) fence = f; else if (f[0] === fence[0] && f.length >= fence.length) fence = ''; continue; }
    const m = !fence && /^ {0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/.exec(line);
    if (m && (m[1] === want || slug(m[1].replace(/[*_`]|\[\[?|\]\]?/g, '')) === s || slug(m[1]) === s)) return n;
  }
  return 0;
}
