// Asking a database in plain words: what Claude is told about it, which is names, types and keys but never rows, and the query it answers
// with. Doing is actions/askdb.js, drawing views/askdb.js, Claude's instructions are in main/aijobs.js; main/db.js reads the names and
// runs the query, read-only.
//
// Ask: { id: of the question under way, state: 'idle' | 'reading' | 'asking' | 'checking' | 'done' | 'failed', view: 'ask' | 'sent', draft, problem: { text, kind, unsent } | null,
//        known: { tables, enums, version, more } | null (as main/db.js readSchema gives them), key: the connection they are of,
//        asking: the question under way, question: the one that this answers, title, sql, note, wrong: why Postgres can't run it | '', editing }
export const MOST = 120 * 1024;
const asks = new Map(); // connection id → Ask, for this session
export function askOf(id) { if (!asks.has(id)) asks.set(id, { id: '', state: 'idle', view: 'ask', draft: '', problem: null, known: null, key: '', asking: '', question: '', title: '', sql: '', note: '', wrong: '', editing: false }); return asks.get(id); }
export const working = (a) => ['reading', 'asking', 'checking'].includes(a.state);
export const canAsk = (d) => !!(d.host && d.database && d.schema && d.user);
export const keyOf = (d) => JSON.stringify([d.host, d.port, d.database, d.schema, d.user]);

const nameOf = (t, home) => (t.schema === home ? t.name : `${t.schema}.${t.name}`);
export const wordsOf = (s) => new Set((String(s).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().match(/[\p{L}\d]{3,}/gu) || []).map((w) => w.replace(/ies$/, 'y').replace(/(?:es|s)$/, '')));
const describe = (t, home) => `${nameOf(t, home)}${t.kind === 'view' ? ' [view]' : ''} (${t.columns.map(([n, type, required]) => `${n} ${type}${required ? ' not null' : ''}`).join(', ')})${t.keys.map((k) => `\n  ${k}`).join('')}`;

// When a database is too big for one question: the tables whose names the question uses come first, then the ones they refer to; of the rest only the names.
export function schemaText({ tables, enums, more }, home, question, most = MOST) {
  const asked = wordsOf(question), score = new Map(tables.map((t) => {
    const own = [...wordsOf(t.name.replace(/_/g, ' '))].filter((w) => asked.has(w)).length, cols = t.columns.reduce((n, [c]) => n + [...wordsOf(c.replace(/_/g, ' '))].filter((w) => asked.has(w)).length, 0);
    return [t, own * 10 + Math.min(cols, 5) + (t.schema === home ? 0.5 : 0)];
  }));
  const near = new Set([...score].filter(([, s]) => s >= 10).flatMap(([t]) => t.keys.map((k) => /REFERENCES (?:"?[\w$]+"?\.)?"?([\w$]+)"?\(/.exec(k)?.[1]).filter(Boolean)));
  for (const t of tables) if (near.has(t.name)) score.set(t, score.get(t) + 5);
  const full = new Set(); let left = most;
  for (const t of [...tables].sort((a, b) => score.get(b) - score.get(a))) { const n = describe(t, home).length + 1; if (n <= left) { full.add(t); left -= n; } }
  const shown = tables.filter((t) => full.has(t)), rest = tables.filter((t) => !full.has(t)).map((t) => nameOf(t, home)), types = new Set(shown.flatMap((t) => t.columns.map(([, type]) => type.replace(/\[\]$/, ''))));
  const names = []; for (const n of rest) { if (left + 20000 < names.join(', ').length) break; names.push(n); }
  return `${shown.map((t) => describe(t, home)).join('\n')}${enums.filter(([type]) => types.has(type)).map(([type, l]) => `\n${type} is one of: ${l.slice(0, 100).map((x) => `'${x}'`).join(', ')}`).join('')}${names.length ? `\nAlso there, without their columns: ${names.join(', ')}${names.length < rest.length ? ` and ${rest.length - names.length} more` : ''}` : ''}${more ? '\n(there are more tables than could be read)' : ''}`;
}
const inside = (s) => String(s).replace(/<(\/?)(tables|query|question|error)\b/gi, '‹$1$2');
// before: { question, sql } asked last; wrong: { sql, error } when Claude's own query didn't work
export const questionText = ({ question, tables, version, before, wrong }) => `Postgres ${inside(version)}\n<tables>\n${inside(tables)}\n</tables>${before?.sql ? `\nThe question before this one: ${inside(before.question)}\n<query>\n${inside(before.sql)}\n</query>` : ''}\n<question>\n${inside(question)}\n</question>${wrong ? `\nYou answered with this query, and Postgres can't run it. Repair it.\n<query>\n${inside(wrong.sql)}\n</query>\n<error>\n${inside(wrong.error)}\n</error>` : ''}`;
