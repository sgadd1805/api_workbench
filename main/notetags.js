'use strict';
// The tags of a note, as Obsidian reads them: #tag in its text (not in code, a link or a heading's marks) and tags in its properties.
const TAG = /(^|[\s,;([>])#([\p{L}\p{N}\p{M}\p{So}_/-]+)/gu;
const valid = (t) => !!t && /[^\d/]/.test(t); // #2026 is no tag

// → [tag without its #, as first written], each once whatever its capitals
function tagsIn(text) {
  const out = new Map(), add = (t) => { const s = t.replace(/^#|\/+$/g, ''); if (valid(s) && !out.has(s.toLowerCase())) out.set(s.toLowerCase(), s); };
  const front = /^---[ \t]*\r?\n([\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(text);
  if (front) {
    let on = false;
    for (const line of (front[1] || '').split(/\r?\n/)) {
      const m = /^tags?[ \t]*:[ \t]*(.*)$/i.exec(line);
      if (m) { on = true; for (const t of m[1].replace(/^\[|\]$/g, '').split(/[,\s]+/)) add(t.replace(/["']/g, '')); } else if (on && /^\s*-\s+/.test(line)) add(line.replace(/^\s*-\s+/, '').trim().replace(/^["']|["']$/g, '')); else if (/\S/.test(line)) on = false;
    }
  }
  let fence = '';
  for (const line of text.slice(front ? front[0].length : 0).split('\n')) {
    const f = /^\s*(?:>\s*)*(`{3,}|~{3,})/.exec(line)?.[1];
    if (f) { if (!fence) fence = f; else if (f[0] === fence[0] && f.length >= fence.length) fence = ''; continue; }
    if (fence || !line.includes('#')) continue;
    for (const m of line.replace(/(`+)(?!`)[^`]*?\1(?!`)/g, ' ').replace(/\[\[[^\]]*\]\]|\]\([^)]*\)/g, '|').matchAll(TAG)) add(m[2]);
  }
  return [...out.values()];
}
// Whether a note's tags have this one, or one nested in it (#work finds #work/urgent).
const hasTag = (tags, tag) => { const t = tag.replace(/^#/, '').toLowerCase(); return tags.some((x) => { const l = x.toLowerCase(); return l === t || l.startsWith(`${t}/`); }); };

module.exports = { tagsIn, hasTag };
