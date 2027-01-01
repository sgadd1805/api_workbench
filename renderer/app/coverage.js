// Which changed lines no test runs, on the Compare branches page and in a ticket's Tests step. main/coverage.js reads JaCoCo's reports, whose
// answer (Coverage) is kept as it comes; drawing is views/coverage.js, doing actions/coverage.js.
//
// A comparison's state (branches.js) gets cover: { key: what was compared, data: Coverage | null, error } and
//   coverRun: { run (pipelines.js), state: 'running' | 'passed' | 'failed' | 'stopped', message, log: its output shows } | null
export const coverKey = (st) => (st.result ? [st.b?.folder, st.result.from, st.result.to, st.spaces].join('\n') : '');
// What is known about the comparison on screen, or null
export const coverOf = (st) => (st.cover?.data && st.cover.key === coverKey(st) ? st.cover.data : null);
const fileIn = (data, path) => data?.files.find((f) => f.path === path) || null;
export const measured = (data) => data?.state === 'ok' && data.total > 0;

export const untested = (data, path) => (fileIn(data, path)?.lines || []).filter((l) => l[1] === 'no').map((l) => l[0]);
// → Map of line → { state: 'yes' | 'part' | 'no', ways: branches taken, all: branches there are }
export const marksFor = (data, path) => new Map((fileIn(data, path)?.lines || []).map(([n, state, ways, all]) => [n, { state, ways, all }]));
// Where "next" goes: the first line of each run of untested lines, in the order of paths; when there are none, of the partly tested ones
export function stopsIn(data, paths) {
  const of = (state) => paths.flatMap((file) => { const l = (fileIn(data, file)?.lines || []); return l.filter((x, i) => x[1] === state && !(i && l[i - 1][1] === state && l[i - 1][0] === x[0] - 1)).map((x) => ({ file, line: x[0] })); });
  const no = of('no'); return no.length ? no : of('part');
}
// [12, 13, 14, 20] → "lines 12-14 and 20"
export function linesText(numbers, most = 6) {
  const runs = []; for (const n of numbers) { const last = runs.at(-1); if (last && last[1] === n - 1) last[1] = n; else runs.push([n, n]); }
  const said = runs.slice(0, most).map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)), more = runs.length - said.length;
  return `line${numbers.length === 1 ? '' : 's'} ${more ? `${said.join(', ')} and more` : said.length > 1 ? `${said.slice(0, -1).join(', ')} and ${said.at(-1)}` : said[0]}`;
}
