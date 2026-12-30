// A QA test plan that Claude drafts from a Rally ticket, and from its branch when there is one: what Claude is given, the format to follow,
// and the note it is saved as. Asking and saving is actions/testplan.js, drawing views/testplan.js, Claude's instructions are JOBS.plan in main/aijobs.js.
//
// DB.settings.testPlan: { format: the note to write it like, from the vault ('' = the app's own format), like: false | true (that note is used), name: such as '{{id}} test plan' },
// and DB.settings.vaultFolders.testplan, the folder the plans go in.
// Plan: { id, state: 'idle' | 'reading' | 'asking' | 'done' | 'failed', view: 'plan' | 'sent', branch: "kind\nname", '' = only the ticket, null = the ticket's own,
//         given: { branch, key, files, skipped, off, story } as storycheck.js has them, format: the format's text; all without secrets,
//         draft: { text, check: [what to look at], read: { branch: name | '', to, files, none: the branch had no changes, ticket, like: note | '' }, was: the draft before | null } | null, edit: it shows as text to change, again: what a new draft is from can be chosen,
//         folder, name: as typed | null, saved: { path, text } | null, there: path of another note with that name | '', saving, problem: { text, kind, unsent } | null }
import { DB, saveDB } from './store.js';
import { fillTemplate } from './vault.js';
import { reviewText } from './review.js';

const LONGEST = 30_000, MOST = 10;
export const OWN_FORMAT = `---
ticket: "{{id}}"
date: {{date}}
tags: [test-plan]
---
# {{id}} {{name}}

Rally: [{{id}}]({{url}})

## What is tested
(one or two sentences)

## Before you start
(the data, accounts and settings that are needed, as a list)

## Test cases
| # | Criterion | Steps | Expected | Result |
| --- | --- | --- | --- | --- |

## Also check
(what else the change can break, as tasks: - [ ])

## Not covered
(what this plan leaves out, and why)
`;

const all = new Map(); // one for each ticket, for the session
const nothing = () => ({ branch: '', key: '', files: null, skipped: [], off: new Set(), story: '' });
export function planOf(id) {
  if (!all.has(id)) all.set(id, { id: '', state: 'idle', view: 'plan', branch: null, given: nothing(), format: '', draft: null, edit: false, again: false, folder: null, name: null, saved: null, there: '', saving: false, problem: null });
  return all.get(id);
}
export const working = (p) => p.state === 'reading' || p.state === 'asking';
export function pickBranch(p, key) { p.branch = key; p.given = nothing(); }

// ---- what is remembered
export const planSettings = () => ({ format: '', like: false, name: '{{id}} test plan', ...DB.settings.testPlan });
export const keepSettings = (x) => { DB.settings.testPlan = { ...planSettings(), ...x }; saveDB(); };
export const folderFor = (p) => p.folder ?? DB.settings.vaultFolders?.testplan ?? '';
export const nameFor = (p, item) => p.name ?? planSettings().name.replaceAll('{{id}}', () => item.id).replaceAll('{{name}}', () => item.name);
// 'US1042 Refunds QA' for US1042 → '{{id}} Refunds QA', so that the next ticket's is named the same way. null when the ticket isn't in it.
export function patternOf(name, item) {
  if (!name.includes(item.id)) return null;
  const known = name.replaceAll(item.id, '{{id}}'); return item.name ? known.replaceAll(item.name, '{{name}}') : known;
}
export function rememberPlace(p, item) {
  const pattern = p.name === null ? null : patternOf(p.name.trim(), item);
  DB.settings.vaultFolders = { ...DB.settings.vaultFolders, testplan: folderFor(p).trim() }; keepSettings(pattern ? { name: pattern } : {});
}

// ---- what Claude is given
export function fillFormat(text, { item, branch = '', name, date }) {
  const known = { id: item.id, name: item.name, url: item.url || '', branch }, whole = fillTemplate(text.replace(/\{\{\s*(id|name|url|branch)\s*\}\}/gi, (m, k) => known[k.toLowerCase()]), date, name);
  return whole.length > LONGEST ? whole.slice(0, LONGEST) : whole;
}
const inside = (s) => String(s).replace(/<(\/?)(ticket|changes|file|format)\b/gi, '‹$1$2');
export const planQuestion = (p, { branch, main, like }) => [`<ticket>\n${inside(p.given.story)}\n</ticket>`, branch ? reviewText(p.given, { a: main, b: branch }) : 'There are no changes to look at yet: write the plan from the ticket alone.',
  `<format from="${like ? 'a note of the developer' : 'the app'}">\n${inside(p.format)}\n</format>`].join('\n\n');

// ---- what Claude answers → { text, check } | null
export function readPlan(answer) {
  const text = String(answer?.text || '').replace(/\r\n/g, '\n').trim().replace(/^```(?:markdown|md)?[ \t]*\n([\s\S]*)\n```$/, '$1').trim(); if (!text) return null;
  return { text: `${text}\n`, check: (Array.isArray(answer.check) ? answer.check : []).map((x) => String(x || '').trim()).filter(Boolean).slice(0, MOST) };
}
// Why the draft may no longer fit: 'branch' | 'ticket' | ''. branch: the side it was written from, as it is now
export const staleBy = (draft, branch, ticket) => (draft.read.branch && branch?.name === draft.read.branch && branch.hash !== draft.read.to ? 'branch' : draft.read.ticket !== ticket ? 'ticket' : '');
