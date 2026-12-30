// Dataview queries in a vault's notes: which text is one, and what each was answered (main/dataview works them out,
// actions/dataview.js asks, views/dataview.js draws). Kept for the session under the note and the query's text. No DOM.
export const isDataview = (info) => /^dataview$/i.test(info.trim().split(/[\s{]/)[0]);
export const isDataviewJs = (info) => /^dataviewjs$/i.test(info.trim().split(/[\s{]/)[0]); // code: never run
// `= this.due` in a note's text → 'this.due', or '' when the code is no query
export const inlineQuery = (code) => /^\s*=(?!=)\s*([\s\S]*\S)\s*$/.exec(code)?.[1] || '';

const answers = new Map(); // note's path → Map(key → { text, inline, answer: null until it's there })
export const keyOf = (text, inline) => (inline ? '=' : '') + text;
export const answersOf = (path) => { if (!answers.has(path)) answers.set(path, new Map()); return answers.get(path); };
export const forgetAnswers = (path) => { answers.delete(path); for (const k of months.keys()) if (k.startsWith(`${path}\0`)) months.delete(k); };

// ---- a CALENDAR's month: 'YYYY-MM'
const months = new Map();
const pad = (n) => String(n).padStart(2, '0');
export const monthOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
// The chosen one, else this month, or the one nearest to it that has notes
export function monthShown(path, text, days, now = new Date()) {
  const chosen = months.get(`${path}\0${text}`); if (chosen) return chosen;
  const here = monthOf(now), n = (m) => +m.slice(0, 4) * 12 + +m.slice(5), all = [...new Set(days.map((d) => d.day.slice(0, 7)))];
  return all.sort((a, b) => Math.abs(n(a) - n(here)) - Math.abs(n(b) - n(here)))[0] || here;
}
export const showMonth = (path, text, month) => months.set(`${path}\0${text}`, month);
export function moveMonth(month, by) { const d = new Date(+month.slice(0, 4), +month.slice(5) - 1 + by, 1); return monthOf(d); }
// Weeks from Monday → [[day or null × 7]]
export function weeksOf(month) {
  const y = +month.slice(0, 4), m = +month.slice(5) - 1, first = (new Date(y, m, 1).getDay() + 6) % 7, last = new Date(y, m + 1, 0).getDate(), out = [];
  for (let i = -first + 1; i <= last; i += 7) out.push(Array.from({ length: 7 }, (_, k) => (i + k > 0 && i + k <= last ? i + k : null)));
  return out;
}
