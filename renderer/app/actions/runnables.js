// Running tasks and pipelines for Claude: from a chat after the person's yes (actions/chat.js), or for an MCP client (mcp.js).
import { taskInfo } from '../tasks.js';
import { runs } from '../pipelines.js';
import { startTaskFor, runPipeline } from './pipelines.js';

// One after another, in their order; one that fails doesn't keep the others from running. signal: stops the one that is running and starts
// no more. ask: somebody is there to type what a script asks for. taskMs: how long to wait for a task to be ready or to end.
// → { results: [{ x, state, message, lines, run }], filled in as they go; done: promise }
export function runAll(list, { signal = new AbortController().signal, ask = false, taskMs = 600_000 } = {}) {
  const results = list.map((x) => ({ x, state: 'skipped', message: '', lines: [] }));
  async function one(r) {
    const { kind, p, item } = r.x;
    if (kind === 'task') { r.state = 'running'; Object.assign(r, await startTaskFor(p, item, { signal, ms: taskMs, seen: (lines) => { r.lines = lines; } })); return; }
    const halt = () => runs.get(item.id)?.stop(), had = runs.get(item.id); r.state = 'running'; signal.addEventListener('abort', halt);
    try {
      const done = runPipeline(p, item, { quiet: true, unattended: !ask, signal }), now = runs.get(item.id); if (now !== had) r.run = now?.run;
      const o = await done; Object.assign(r, { state: o.state, message: o.message, run: o.run });
    } finally { signal.removeEventListener('abort', halt); }
  }
  const done = (async () => {
    for (const r of results) {
      if (signal.aborted) break;
      try { await one(r); } catch (err) { Object.assign(r, { state: 'failed', message: err.message }); }
    }
    return results;
  })();
  return { results, done };
}
