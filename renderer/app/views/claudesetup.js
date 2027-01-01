// The Claude Code setup page (S.page === 'claudesetup'; actions/claudesetup.js): its kinds of things in the sidebar, and a list of
// one kind with the item picked in it below. What is shown comes from claudesetup.js.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { DB, S } from '../store.js';
import { HISTORY_DEFAULTS } from '../localhistory.js';
import { KINDS, titleOf, ONE, setupPlaces, setupFolder, placeName, shortPath, scopeName, STATES, STATE_HINT, WHO, whenOf, onlyFor, RULES, MODES, FILTERS, itemsOf, countOf, shownItems, groupsOf, picked, canChange, isHidden, masked, commandOf, creates } from '../claudesetup.js';
import { btn } from './gitpage.js';

const C = S.claudeSetup;
const options = (all, now) => all.map(([v, label]) => `<option value="${esc(v)}" ${v === now ? 'selected' : ''}>${esc(label)}</option>`).join('');
const id = (x) => `data-id="${esc(x.id)}"`;

// ---- sidebar
export function setupSideHtml() {
  const d = C.data, folder = setupFolder(), problems = d?.problems || [];
  return `<div class="side-list-title"><label for="cs-project">Project</label></div><div class="pad"><select id="cs-project" class="w-full"><option value="">None, only yours</option>${options(setupPlaces().map((p) => [p.folder, p.name]), folder)}</select></div>
    ${KINDS.map(([kind, title, name]) => `<button class="sidebar-item cs-kind${C.kind === kind ? ' active' : ''}" data-action="ccsetup-kind" data-kind="${kind}"${C.kind === kind ? ' aria-current="true"' : ''}>${icon(name)}<span class="item-name">${title}</span>${d ? `<span class="hint">${countOf(kind)}</span>` : ''}</button>`).join('')}
    ${problems.length ? `<div class="side-list-title warn-text cs-look">${icon('warning')} ${problems.length} thing${problems.length > 1 ? 's' : ''} to look at</div>${problems.map((p) => `<button class="cs-problem hint" data-action="ccsetup-problem" data-kind="${p.kind}" data-id="${esc(p.id || '')}">${esc(p.text)}</button>`).join('')}` : ''}`;
}

// ---- parts
const field = (label, html, forId = '') => `<div class="cs-field">${forId ? `<label for="${forId}">${label}</label>` : `<span>${label}</span>`}<div>${html}</div></div>`;
const input = (name, value, { off = false, hint = '', mono = false } = {}) => `<input type="text" id="cs-${name}" data-cs="${name}" class="w-full${mono ? ' cs-mono' : ''}" value="${esc(value)}" placeholder="${esc(hint)}" ${off ? 'readonly' : ''} spellcheck="false" />`;
const head = (title, hint, buttons = '') => `<div class="page-head"><h3>${title}</h3><span class="grow"></span>${buttons}</div><p class="hint cs-about">${hint}</p>`;
const listOf = (groups, row) => (groups.length ? `<div class="cs-list">${groups.map((g) => `<div class="cs-group">${esc(g.title)}${g.path ? ` <code>${esc(g.path)}</code>` : ''}</div>${g.items.map(row).join('')}`).join('')}</div>` : '');
const row = (name, text, state = '', { x = null, dim = false } = {}) => {
  const inner = `<b>${esc(name)}</b><span class="cs-text">${text}</span>`;
  return `<div class="cs-row${x && C.at === x.id ? ' active' : ''}${dim ? ' cs-dim' : ''}">${x ? `<button class="cs-open" data-action="ccsetup-pick" ${id(x)} ${C.at === x.id ? 'aria-current="true"' : ''}>${inner}</button>` : `<div class="cs-open">${inner}</div>`}<div class="cs-state">${state}</div></div>`;
};
let n = 0; // the selects of a page, told apart
const stateSelect = (x, all, now, title) => (x.fixed ? '<span class="hint">Set by your organization</span>' : `<select id="cs-state-${n++}" data-cs-state="${esc(x.id)}" aria-label="${esc(title)}" title="${esc(STATE_HINT[now] || '')}">${options(all, now)}</select>`);
const chips = (tools, off) => `${tools.map((t, i) => `<span class="cs-tool"><code>${esc(t)}</code>${off ? '' : `<button class="row-btn" data-action="ccsetup-tool-drop" data-i="${i}" title="Take out ${esc(t)}" aria-label="Take out ${esc(t)}">${icon('close', { size: 11 })}</button>`}</span>`).join('')}${off ? '' : btn('ccsetup-tool', '+ Tool', 'Add a tool')}${off && !tools.length ? '<span class="hint">None</span>' : ''}`;
const FOOT = (text) => `<p class="hint cs-foot">${icon('lock')}<span>${text}</span></p>`;
const bin = () => (C.data.trash === 'Trash' ? 'the Trash' : 'the recycle bin');
const keeps = () => (({ ...HISTORY_DEFAULTS, ...DB.settings.localHistory }).on ? 'Every save keeps the earlier version, and' : 'Local history is off, so a save keeps no earlier version, but');
const RUNS = 'Adding or approving a server or hook lets Claude Code run its command on this computer, so the app shows the whole command and asks first.';

// ---- skills, slash commands and subagents
const ABOUT = {
  skills: ['What Claude Code can use', 'Your own skills work in every project.'], commands: ['What you can start with a / in Claude Code', 'Your own commands work in every project. A skill can do the same, and more.'], agents: ['Helpers that Claude Code gives a task to', 'Your own subagents work in every project.'],
};
const about = (kind) => `${ABOUT[kind][0]}${placeName() ? ` in ${esc(placeName())}` : ''}. ${ABOUT[kind][1]}`;
const SHADOW = { skill: 'a skill has the same name', user: 'yours has the same name', project: 'the project\'s has the same name', managed: 'your organization\'s has the same name', synced: 'the one from claude.ai has the same name', plugin: 'a plugin\'s has the same name' };
function fieldsHtml(kind, v, off) {
  const agent = kind === 'agents';
  return `${field(kind === 'commands' ? 'What it does' : 'When to use it', input('description', v.description, { off }), 'cs-description')}
    ${agent ? field('Model', input('model', v.model, { off, hint: 'The same as the session. Or sonnet, opus, haiku…' }), 'cs-model') : ''}
    ${kind === 'commands' ? field('What follows it', input('hint', v.hint, { off, hint: '[ticket]' }), 'cs-hint') : ''}
    ${kind === 'skills' ? field('Who can start it', `<select id="cs-who" data-cs="who" ${off ? 'disabled' : ''}>${options(WHO, v.who)}</select>${v.who === 'claude' ? '' : ` <span class="hint">You start it by typing <code id="cs-slash">/${esc(C.form ? C.form.name.trim() || 'name' : picked().name)}</code></span>`}`, 'cs-who') : ''}
    ${field(agent ? 'Tools it can use' : 'Runs without asking', `<div class="cs-tools">${chips(v.tools, off)}${agent && !v.tools.length && !off ? '<span class="hint">All of them, until you name some</span>' : ''}</div>`)}
    ${field('Instructions', `<textarea id="cs-body" data-cs="body" class="cs-mono" rows="${Math.min(24, Math.max(8, v.body.split('\n').length + 1))}" spellcheck="false" ${off ? 'readonly' : ''}>\n${esc(v.body)}</textarea>`, 'cs-body')}`;
}
function detailHtml(x) {
  const off = !canChange(x) || x.broken || x.big, v = C.draft.values, extras = C.extras[x.id];
  const why = x.big ? 'This file is too large to show here.' : x.broken ? 'The top of this file isn\'t valid YAML. Open the file and repair it to change it here.' : x.scope === 'plugin' ? 'This one belongs to a plugin. An update would undo a change, so copy it to yours to make your own.' : x.scope === 'synced' ? 'This one is synced from claude.ai. Change it there, or copy it to yours.' : x.scope === 'managed' ? 'Your organization put this one here.' : '';
  return `<section class="cs-detail" id="cs-detail" aria-label="${esc(x.name)}"><div class="cs-detail-head"><b>${esc(x.name)}</b> <code>${esc(shortPath(x.path))}</code><span class="grow"></span>
      ${x.scope !== 'user' ? btn('ccsetup-copy', 'Copy to yours', '', { data: 'data-scope="user"' }) : setupFolder() ? btn('ccsetup-copy', 'Copy to the project', '', { data: 'data-scope="project"' }) : ''}${btn('ccsetup-open', 'Open file', x.path, { data: `data-path="${esc(x.path)}"` })}
      ${canChange(x) ? btn('ccsetup-delete', 'Delete…') : ''}${off ? '' : btn('ccsetup-save', 'Save', '', { cls: 'btn-primary', off: !C.draft.changed })}</div>
    ${why ? `<p class="${x.broken ? 'warn-text' : 'hint'}">${why}</p>` : ''}${x.big || x.broken ? '' : fieldsHtml(C.kind, v, off)}
    ${extras?.length ? field('Other files', `<div class="cs-tools">${extras.map((f) => btn('ccsetup-extra', `<code>${esc(f)}</code>`, '', { data: `data-file="${esc(f)}"` })).join('')}</div>`) : ''}</section>`;
}
function filesOf(kind) {
  const all = itemsOf(kind), items = shownItems(kind), one = ONE[kind], x = picked();
  const state = (i) => (kind === 'skills' ? (i.scope === 'plugin' ? '<span class="hint">With its plugin</span>' : stateSelect(i, STATES, i.state, `${i.name}: on or off`)) : kind === 'agents' ? (i.off ? '<span class="hint">With its plugin</span>' : stateSelect(i, [['on', 'On'], ['off', 'Off']], i.state, `${i.name}: on or off`)) : i.off ? '<span class="hint">With its plugin</span>' : '');
  const text = (i) => (i.shadowed ? `<span class="warn-text">Not used, because ${SHADOW[i.shadowed]}.</span>` : `${i.off ? 'Its plugin is off. ' : ''}${esc(i.description || i.body.trim().split('\n')[0].slice(0, 200)) || '<span class="hint">Nothing says when to use it</span>'}`);
  const dirs = { user: `${C.data.own}/${kind}`, project: `${C.data.folder}/.claude/${kind}` }, groups = groupsOf(items).map((g) => ({ title: scopeName(kind, g.scope), path: dirs[g.scope] ? shortPath(dirs[g.scope]) : '', items: g.items }));
  return `${head(titleOf(kind), about(kind), `${btn('ccsetup-folder', 'Open folder', `Where your own ${titleOf(kind).toLowerCase()} are`)}${btn('ccsetup-new', `+ New ${one}`, '', { cls: 'btn-primary' })}`)}
    ${all.length ? `<div class="cs-filters">${FILTERS.filter(([f]) => f !== 'project' || setupFolder()).map(([f, label, pass]) => `<button class="cs-chip${C.filter === f ? ' on' : ''}" data-action="ccsetup-filter" data-filter="${f}" aria-pressed="${C.filter === f}">${label} <b>${all.filter(pass).length}</b></button>`).join('')}<span class="grow"></span><input type="text" id="cs-find" value="${esc(C.find)}" placeholder="Find a ${one}" aria-label="Find a ${one}" /></div>` : ''}
    <div id="cs-found">${foundHtml(groups, all, one, (i) => row(i.name, text(i), state(i), { x: i, dim: i.off || i.state === 'off' }))}</div>${x ? detailHtml(x) : ''}
    ${FOOT(`Read from this computer. Nothing is sent. ${keeps()} a deleted ${one} goes to ${bin()}.`)}`;
}
const foundHtml = (groups, all, one, draw) => listOf(groups, draw) || `<div class="cs-empty">${all.length ? 'Nothing matches.' : `There is no ${one} yet.`}</div>`;

// ---- the form for a new one
const where = (f, more = '') => field('Where', `<div class="cs-where" role="radiogroup" aria-label="Where">${[['user', 'Yours, in every project'], ...(setupFolder() ? [['project', `${placeName()}, shared with the team`], ...(f.kind === 'servers' ? [['local', `${placeName()}, only you`]] : [])] : [])].map(([v, label]) => `<label><input type="radio" name="cs-scope" data-cs-form="scope" value="${v}" ${f.scope === v ? 'checked' : ''}/> ${esc(label)}</label>`).join('')}</div>${more}`);
const WHAT = { skills: 'A skill is a set of instructions that Claude Code picks up when a task fits.', commands: 'A slash command is a prompt that you start by typing its name. $ARGUMENTS in it stands for what you type after it.', agents: 'A subagent is a helper with its own instructions, which Claude Code gives a task to.', servers: 'An MCP server gives Claude Code tools and data. Claude Code starts its command, or connects to its address.' };
function formHtml(f) {
  const server = f.kind === 'servers';
  return `${head(server ? 'Add a server' : `New ${ONE[f.kind]}`, WHAT[f.kind])}<section class="cs-form">${where(f)}
    ${field('Name', `<input type="text" id="cs-name" data-cs-form="name" class="w-full cs-mono" value="${esc(f.name)}" placeholder="${server ? 'postgres-test' : 'refund-check'}" spellcheck="false" />`, 'cs-name')}
    ${server ? serverFields(f.values) : fieldsHtml(f.kind, f.values, false)}</section>
    <div class="cs-actions"><span class="hint grow">${server ? 'Writes' : 'Creates'} <code id="cs-creates">${esc(creates())}</code></span>${server ? '' : btn('ccsetup-write', C.writing ? 'Claude is writing…' : 'Write it with Claude…', 'Describe it, and Claude fills in the form', { off: !!C.writing })}${btn('ccsetup-cancel', 'Cancel')}${btn('ccsetup-create', server ? 'Add…' : 'Create', '', { cls: 'btn-primary' })}</div>`;
}

// ---- MCP servers
const hiddenBox = (name, value, more = '') => `<div class="cs-secret"><input type="text" id="cs-${name}" class="w-full cs-mono" value="${esc(masked(value))}" readonly title="Press Show to see or change it" />${btn('ccsetup-show', 'Show', '', { data: `data-of="${name}"` })}${more}</div>`;
const box = (name, value, off, hint = '') => (isHidden(value) ? hiddenBox(name, value) : input(name, value, { off, hint, mono: true }));
function serverFields(v, off = false) {
  const web = v.type !== 'stdio', list = web ? 'headers' : 'env';
  const drop = (x, i) => (off ? '' : `<button class="row-btn" data-action="ccsetup-pair-drop" data-i="${i}" title="Take out ${esc(x.name)}" aria-label="Take out ${esc(x.name)}">${icon('close', { size: 13 })}</button>`);
  return `${field('Kind', `<select id="cs-type" data-cs="type" ${off ? 'disabled' : ''}>${v.type ? '' : '<option value="">Choose…</option>'}${options([['stdio', 'A command on this computer'], ['http', 'An address (HTTP)'], ['sse', 'An address (SSE, older)']], v.type)}</select>`, 'cs-type')}
    ${web ? field('Address', box('url', v.url, off, 'https://mcp.example.com/mcp'), 'cs-url') : `${field('Command', box('command', v.command, off, 'npx'), 'cs-command')}${field('Arguments', box('args', v.args, off, '-y some-mcp-server'), 'cs-args')}`}
    ${v[list].map((x, i) => field(`<code>${esc(x.name)}</code>`, isHidden(x.value) ? hiddenBox(`${list}-${i}`, x.value, drop(x, i)) : `<div class="cs-secret"><input type="text" id="cs-${list}-${i}" data-cs-pair="${i}" class="w-full cs-mono" value="${esc(x.value)}" ${off ? 'readonly' : ''} spellcheck="false" />${drop(x, i)}</div>`, `cs-${list}-${i}`)).join('')}
    ${off ? '' : field('', btn('ccsetup-pair', web ? '+ Header' : '+ Variable', web ? 'A header sent with each request, such as Authorization' : 'An environment variable the command gets'))}`;
}
function serversHtml() {
  const items = itemsOf('servers'), x = picked(), folder = setupFolder(), paths = { user: C.data.state, local: C.data.state, project: `${C.data.folder}/.mcp.json` };
  const state = (s) => (s.off ? '<span class="hint">With its plugin</span>' : !folder ? '' : s.state === 'ask' ? `<span class="warn-text">Not approved yet</span> ${btn('ccsetup-approve', 'Approve', '', { data: id(s) })}` : stateSelect(s, [['on', 'On'], ['off', 'Off here']], s.state, `${s.name}: on or off in this project`));
  const groups = groupsOf(items).map((g) => ({ title: scopeName('servers', g.scope), path: paths[g.scope] ? shortPath(paths[g.scope]) : '', items: g.items }));
  return `${head('MCP servers', `Tools and data that Claude Code can reach${placeName() ? ` in ${esc(placeName())}` : ''}. Keys and tokens stay hidden until you press Show.${folder ? '' : ' Choose a project to turn one off there.'}`, btn('ccsetup-new', '+ Add server', '', { cls: 'btn-primary' }))}
    ${listOf(groups, (s) => row(s.name, `<code>${esc(commandOf(s))}</code>`, state(s), { x: s, dim: s.off || s.state === 'off' })) || '<div class="cs-empty">There is no MCP server yet.</div>'}
    ${x ? `<section class="cs-detail" id="cs-detail" aria-label="${esc(x.name)}"><div class="cs-detail-head"><b>${esc(x.name)}</b><span class="grow"></span>${canChange(x) ? `${btn('ccsetup-delete', 'Delete…')}${btn('ccsetup-save', 'Save', '', { cls: 'btn-primary', off: !C.draft.changed })}` : ''}</div>
      ${canChange(x) ? '' : '<p class="hint">This one belongs to a plugin, and is changed by its updates.</p>'}${serverFields(C.draft.values, !canChange(x))}</section>` : ''}${FOOT(RUNS)}`;
}

// ---- the other kinds
const own = (scope) => ['user', 'project', 'local'].includes(scope);
const settingsPath = (scope) => (scope === 'plugin' ? '' : shortPath(C.data.files.find((f) => f.scope === scope)?.path || ''));
function hooksHtml() {
  const groups = groupsOf(itemsOf('hooks')).map((g) => ({ title: scopeName('hooks', g.scope), path: settingsPath(g.scope), items: g.items }));
  return `${head('Hooks', 'Commands that Claude Code runs by itself at a certain moment.', btn('ccsetup-hook', '+ Add hook', '', { cls: 'btn-primary' }))}
    ${C.data.hooksOff ? '<p class="warn-text">All hooks are turned off by disableAllHooks in a settings file.</p>' : ''}
    ${listOf(groups, (h) => row(whenOf(h), `<code>${esc(h.what)}</code>${[onlyFor(h.matcher), h.type !== 'command' ? `Kind: ${esc(h.type)}` : '', h.plugin, h.off ? 'its plugin is off' : ''].filter(Boolean).map((t) => `<span class="hint">${esc(t)}</span>`).join('')}`, own(h.scope) ? `${btn('ccsetup-hook', 'Edit', '', { data: id(h) })}${btn('ccsetup-hook-delete', 'Delete…', '', { data: id(h) })}` : '', { dim: h.off || C.data.hooksOff })) || '<div class="cs-empty">There is no hook yet.</div>'}${FOOT(`${RUNS} A single hook can't be turned off, only deleted.`)}`;
}
function docsHtml() {
  const items = itemsOf('docs'), missing = C.data.missing;
  const groups = groupsOf([...items, ...missing.map((m) => ({ ...m, missing: true }))]).map((g) => ({ title: scopeName('docs', g.scope), items: g.items }));
  const say = (d) => (d.missing ? { user: 'What Claude Code should know in every project', project: 'What it should know about this project, shared with the team', local: 'What it should know about this project, only for you' }[d.scope] : [`${d.lines.toLocaleString()} line${d.lines === 1 ? '' : 's'}`, d.note].filter(Boolean).join('. '));
  return `${head('CLAUDE.md and rules', `What Claude Code reads at the start${placeName() ? ` in ${esc(placeName())}` : ''}, or once it works on the files a rule is for.`, btn('ccsetup-rule-file', '+ New rule file', '', { cls: 'btn-primary' }))}
    ${listOf(groups, (d) => row(shortPath(d.path), `<span class="${d.note?.startsWith('Not read') ? 'warn-text' : ''}">${esc(say(d))}</span>`, d.missing ? btn('ccsetup-make', 'Create', '', { data: `data-path="${esc(d.path)}"` }) : `${btn('ccsetup-open', 'Open file', d.path, { data: `data-path="${esc(d.path)}"` })}${own(d.scope) ? btn('ccsetup-doc-delete', 'Delete…', '', { data: id(d) }) : ''}`, { dim: d.missing }))}
    ${FOOT(`Read from this computer. Nothing is sent. A deleted file goes to ${bin()}. Files in folders inside the project aren't listed.`)}`;
}
function pluginsHtml() {
  const has = (p) => Object.entries(p.has).filter(([, k]) => k).map(([k, c]) => `${c} ${{ skills: 'skill', commands: 'command', agents: 'subagent', hooks: 'hook', servers: 'MCP server' }[k]}${c > 1 ? 's' : ''}`).join(', ');
  const groups = groupsOf(itemsOf('plugins')).map((g) => ({ title: scopeName('plugins', g.scope), items: g.items }));
  return `${head('Plugins', 'Skills, commands, subagents, hooks and servers that come as one.')}
    ${listOf(groups, (p) => row(p.name, `${p.there ? esc(p.description) : '<span class="warn-text">Turned on, but not installed on this computer</span>'}<span class="hint">${esc([has(p), p.version && `version ${p.version}`, p.from && `from ${p.from}`].filter(Boolean).join(' · '))}</span>`, stateSelect(p, [['on', 'On'], ['off', 'Off']], p.on ? 'on' : 'off', `${p.name}: on or off`), { dim: !p.on })) || '<div class="cs-empty">There is no plugin yet.</div>'}
    ${FOOT('To install, update or remove a plugin, type <code>/plugin</code> in Claude Code. That downloads it, which this app doesn\'t do.')}`;
}
function rulesHtml() {
  const { modes } = C.data, groups = groupsOf(itemsOf('rules')).map((g) => ({ title: scopeName('rules', g.scope), path: settingsPath(g.scope), items: g.items }));
  return `${head('Permissions', 'What Claude Code may do by itself. Never wins over Asks first, and that over Without asking.', btn('ccsetup-rule', '+ Add rule', '', { cls: 'btn-primary' }))}
    ${modes.length ? `<p class="hint">Without a rule, Claude Code ${esc(MODES[modes.at(-1).mode] || modes.at(-1).mode)} (<code>defaultMode</code> in <code>${esc(settingsPath(modes.at(-1).scope))}</code>).</p>` : ''}
    ${listOf(groups, (r) => row(RULES.find(([k]) => k === r.which)[1], `<code>${esc(r.rule)}</code>`, own(r.scope) ? btn('ccsetup-rule-delete', 'Delete', '', { data: id(r) }) : '')) || '<div class="cs-empty">There is no rule yet.</div>'}${FOOT('Read from this computer. Nothing is sent. A deleted rule can be put back with Undo.')}`;
}
function filesHtml() {
  const groups = groupsOf(itemsOf('files')).map((g) => ({ title: scopeName('files', g.scope), items: g.items }));
  return `${head('Settings files', 'Where all of this is kept. Lower ones win over higher ones, except your organization\'s, which always win.')}
    ${listOf(groups, (f) => row(shortPath(f.path), f.error ? `<span class="warn-text">${esc(f.error)}</span>` : f.there ? (f.keys.length ? `Holds ${esc(f.keys.slice(0, 12).join(', '))}${f.keys.length > 12 ? ` and ${f.keys.length - 12} more` : ''}` : 'Empty') : 'Not there yet', f.there ? btn('ccsetup-open', 'Open file', f.path, { data: `data-path="${esc(f.path)}"` }) : f.scope === 'state' ? '' : btn('ccsetup-make', 'Create', '', { data: `data-path="${esc(f.path)}"` }), { dim: !f.there }))}
    ${FOOT('These files can hold keys and tokens, and the editor shows them in full. Claude Code writes <code>.claude.json</code> itself while it runs.')}`;
}

const DRAW = { hooks: hooksHtml, docs: docsHtml, servers: serversHtml, plugins: pluginsHtml, rules: rulesHtml, files: filesHtml };
export function setupPageHtml() {
  n = 0;
  if (!C.data) return `<div class="cs-page">${head(titleOf(C.kind), C.error ? `<span class="error-text">${esc(C.error)}</span>` : 'Reading…')}</div>`;
  return `<div class="cs-page">${C.error ? `<p class="error-text">${esc(C.error)}</p>` : ''}${C.form ? formHtml(C.form) : DRAW[C.kind] ? DRAW[C.kind]() : filesOf(C.kind)}</div>`;
}
