// The totals a job prints in its log ("Export done: read=1200, failed=13"), and the limits that say whether its run was good. A job can end
// with exit code 0 though records failed. Used by main/tasks.js for tasks, and by the app's pages for script steps of pipelines. No DOM.
//
// Total: { id, find: what the log says: 'failed' (the number right after it, as in "failed: 13" or failed=13), '{n} records failed' (the
//          number stands where {n} is) or '/failed (\d+)/' (the first group),
//   op, limit: what the number has to be, take: 'last' (the last time it comes) | 'sum' (all of them together),
//   need: the run also fails when it never comes }
// What is found: { name, value (null: it never came), op, limit, ok }

export const TOTAL_OPS = [['atMost', 'is at most'], ['equals', 'is exactly'], ['atLeast', 'is at least']];
export const TOTAL_DEFAULTS = { find: '', op: 'atMost', limit: '0', take: 'last', need: true };
export const MAX_TOTALS = 20;

const NUM = '-?(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?', END = '(?!\\w|[.:/-]\\d|,\\d{3}(?!\\d))'; // 1,200 and 99.5, but not the 10 of 10ms or 10.0.0.1
const START = '(?<![\\w.,:/-])';
const literal = (text) => text.trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
const OWN = /^[▶■] /; // the app's own lines
const numberOf = (text) => { const t = String(text ?? '').trim().replace(/,(?=\d{3}(?!\d))/g, ''); return /^-?(?:\d+\.?\d*|\.\d+)$/.test(t) ? Number(t) : NaN; };
export const numberText = (n) => n.toLocaleString('en-US', { maximumFractionDigits: 10 });

// → RegExp whose first group is the number; throws for one that can't be used
function patternOf(find) {
  const text = find.trim(), own = /^\/(.+)\/([a-z]*)$/.exec(text);
  if (own) {
    let re; try { re = new RegExp(own[1], own[2].replace(/[gy]/g, '')); } catch (err) { throw new Error(err.message, { cause: err }); }
    if (new RegExp(`${own[1]}|`, re.flags).exec('').length < 2) throw new Error(`Put the number of ${text} in brackets, as in /failed (\\d+)/`);
    return re;
  }
  const [before, after, more] = text.split('{n}');
  if (more !== undefined) throw new Error('Write {n} only once: it stands for the number');
  const edge = /^\w/.test(before.trim()) ? '(?<!\\w)' : '', gap = (s) => (/\s/.test(s) ? '\\s+' : '');
  if (after === undefined) return new RegExp(`${edge}${literal(text)}["'\\])]*\\s*[:=]?>?\\s*["']?(${NUM})${END}`, 'i');
  if (!before.trim() && !after.trim()) throw new Error('Write the words next to the number too, as in "{n} records failed"');
  return new RegExp(`${before.trim() ? edge + literal(before) + gap(/\s$/.exec(before)?.[0] || '') : START}(${NUM})${after.trim() ? gap(/^\s/.exec(after)?.[0] || '') + literal(after) + (/\w$/.test(after.trim()) ? '(?!\\w)' : '') : END}`, 'i');
}

export const filled = (list) => (list || []).filter((t) => String(t.find || '').trim());
export const totalName = (t) => (/^\/.+\/[a-z]*$/.test(t.find.trim()) ? t.find.trim() : t.find.replace('{n}', ' ').replace(/\s+/g, ' ').trim().replace(/[\s:=]+$/, '') || t.find.trim());
// Why a total can't be checked as it is written, or ''
export function totalProblem(t) {
  if (!String(t.find || '').trim()) return '';
  if (Number.isNaN(numberOf(t.limit))) return `Enter a number for "${totalName(t)}"`;
  try { patternOf(t.find); return ''; } catch (err) { return err.message; }
}
export const totalsProblem = (list) => filled(list).map(totalProblem).find(Boolean) || '';

const should = { atMost: 'at most ', atLeast: 'at least ', equals: '' };
export const limitText = (t) => `${should[t.op]}${numberText(t.limit)}`;
export const foundText = (t) => `${t.name} ${t.value === null ? 'not found' : numberText(t.value)}`;
const badText = (t) => (t.value === null ? `"${t.name}" never came in its log` : `${t.name} is ${numberText(t.value)}, but should be ${limitText(t)}`);

// Reads a run's lines as they come → { add(line), result() → { totals: [what is found], problem: why the run isn't good, or '' } }
export function totalsJudge(list) {
  const why = totalsProblem(list); if (why) throw new Error(why);
  const all = filled(list).slice(0, MAX_TOTALS).map((t) => ({ t, re: patternOf(t.find), value: null }));
  return {
    add({ text }) {
      if (OWN.test(text)) return;
      for (const x of all) {
        const n = numberOf(x.re.exec(text)?.[1]); if (Number.isNaN(n)) continue;
        x.value = x.t.take === 'sum' && x.value !== null ? Number((x.value + n).toPrecision(15)) : n;
      }
    },
    result() {
      const totals = all.map(({ t, value }) => {
        const limit = numberOf(t.limit), ok = value === null ? t.need === false : t.op === 'atLeast' ? value >= limit : t.op === 'equals' ? value === limit : value <= limit;
        return { name: totalName(t), value, op: t.op, limit, ok };
      });
      return { totals, problem: totals.filter((x) => !x.ok).map(badText).join('; ') };
    },
  };
}

// The lines of the last run in a log: those after the app's line that says it began
export const lastRunLines = (lines) => lines.slice(lines.findLastIndex((l) => /^▶ /.test(l.text)) + 1);

// Numbers in a log that may be totals, the latest first → [{ find, value, line }]
export function totalsIn(lines, max = 20) {
  const out = new Map();
  const add = (find, value, line) => { const k = find.toLowerCase(); if (!out.has(k) && out.size < max) out.set(k, { find, value, line: line.trim().slice(0, 200) }); };
  for (let i = lines.length - 1; i >= 0 && out.size < max; i--) {
    const { text } = lines[i]; if (OWN.test(text)) continue;
    const line = text.slice(0, 2000);
    for (const m of line.matchAll(new RegExp(`(?<![\\w.:/-])([A-Za-z_][\\w-]*(?: [A-Za-z_][\\w-]*){0,3})["']?\\s*[:=]\\s*["']?(${NUM})${END}`, 'g'))) add(m[1], m[2], line);
    for (const m of line.matchAll(new RegExp(`${START}(${NUM}) ([a-z]+(?: (?:failed|skipped|written|read|processed|rejected|errors?|ok))?)(?![\\w:=])`, 'g'))) if (!/^(ms|s|sec|seconds?|minutes?|min|hours?|days?|bytes|[kmg]b|of|to|and|at|in|on)\b/.test(m[2])) add(`{n} ${m[2]}`, m[1], line);
  }
  return [...out.values()];
}
