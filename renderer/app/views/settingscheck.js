// The Settings check page (S.page === 'settingscheck'; actions/settingscheck.js): its setup, every setting with its value in each environment, and
// for the one that was clicked, where each value comes from. main/settingscheck.js reads and compares.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { GENERAL, currentPlace } from '../store.js';
import { FILTERS, LABELS, SOURCE_NAMES, checkOf, folderOf, inFilter, problemOf, settingsSetup, shownSettings, statusOf, titleOf, whyOf } from '../settingscheck.js';
import { btn } from './gitpage.js';

const SHOWN = 500, count = (n, what) => `${n.toLocaleString()} ${what}${n === 1 ? '' : 's'}`;
const DOTS = '<span class="hint" title="Secret: compared, but not shown" aria-label="hidden">••••••••</span>';
const valueHtml = (r, x) => (r.hidden ? DOTS : x.value === '' ? '<span class="hint">(empty)</span>' : `<span class="sc-value">${esc(x.value)}</span>`);
const fileName = (f) => f.split('/').pop(), placeOf = (x) => `${fileName(x.file)}${x.line ? `, line ${x.line}` : ''}`;

// ---- the setup
const field = (key, label, value, hint = '') => `<div class="spec-row"><label class="sc-label" for="sc-${key}">${label}</label><input type="text" id="sc-${key}" class="grow" data-sc="${key}" value="${esc(value)}" placeholder="${esc(hint)}" spellcheck="false" autocomplete="off"/></div>`;
const box = (title, body) => `<section class="sc-box" aria-label="${esc(title)}"><h4>${title}</h4>${body}</section>`;
function lookedHtml(c, s) {
  const l = c.looked; if (!l) return '';
  if (l.state === 'reading') return '<p class="hint" role="status">Looking at the folder…</p>';
  if (!l.ok) return `<p class="error-text">${esc(l.error)}</p>`;
  const choose = l.services.length > 1 ? `<div class="spec-row"><label class="sc-label" for="sc-service">Program</label><select id="sc-service" data-sc="service"><option value="">Choose…</option>${l.services.map((x) => `<option value="${esc(x)}" ${x === s.service ? 'selected' : ''}>${esc(x === '.' ? 'the folder itself' : x)}</option>`).join('')}</select></div>` : '';
  return choose + (choose && !l.service ? `<p class="hint">There are ${l.services.length} programs with settings files in this folder.</p>` : `<p class="hint">Found ${count(l.files, 'settings file')} and ${count(l.settings, 'setting')} that the code reads.${l.files ? '' : ' Spring\'s files are named application.yml or application.properties; give others below as another settings file.'}</p>`) + l.warnings.map((w) => `<p class="warn-text">⚠ ${esc(w)}</p>`).join('');
}
function setupHtml(p, c) {
  const s = c.draft, problem = problemOf(p, s);
  const env = (e, i) => {
    const input = (key, label, hint) => `<input type="text" id="sc-${key}-${i}" data-sc-env="${key}" data-index="${i}" value="${esc(e[key])}" aria-label="${label}" placeholder="${hint}" spellcheck="false" autocomplete="off"/>`;
    return `<div class="sc-env">${input('name', 'Name', 'Test')}${input('profiles', 'Spring profiles', 'none')}<select id="sc-databaseId-${i}" data-sc-env="databaseId" data-index="${i}" aria-label="Database connection"><option value="">${p.databases.length ? 'none' : 'none yet'}</option>${p.databases.map((d) => `<option value="${esc(d.id)}" ${d.id === e.databaseId ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select>${input('file', 'Another settings file', 'none')}${btn('sc-env-delete', '✕', `Take out ${e.name || 'this environment'}`, { data: `data-index="${i}"` })}</div>`;
  };
  return `<div class="jc-page"><div class="page-head jc-title"><h3>${titled(p)}</h3><span class="grow"></span>${p.settingsCheck ? btn('sc-cancel', 'Cancel') : ''}${btn('sc-save', 'Save and check', problem, { cls: 'btn-primary', off: !!problem })}</div>
    ${p.settingsCheck ? '' : '<p class="hint">Shows each setting\'s default in the code, its value in your settings files and in a database table, and which one wins, for your environments side by side. Nothing is changed.</p>'}
    ${box('Code', `<div class="spec-row"><label class="sc-label" for="sc-codeFolder">Code folder</label><input type="text" id="sc-codeFolder" class="grow mono" data-sc="codeFolder" value="${esc(s.codeFolder)}" placeholder="${esc(p.codeFolder || 'the folder with your program\'s code')}" spellcheck="false" autocomplete="off"/>${btn('sc-folder', 'Browse…')}</div>${lookedHtml(c, s)}`)}
    ${box('Environments to compare', `<div class="sc-env hint" aria-hidden="true"><span>Name</span><span>Spring profiles</span><span>Database connection</span><span>Another settings file (optional)</span><span></span></div>${s.environments.map(env).join('')}${btn('sc-env-new', '+ Environment')}${p.databases.length ? '' : '<p class="hint">To read a database table, <button class="link-btn" data-action="open-database">add its connections on the Database page</button> first.</p>'}`)}
    ${box('Settings in a database table (optional)', `${field('table', 'Table', s.table, 'e.g. app_setting, or a schema and a name')}${field('nameColumn', 'Column with the name', s.nameColumn, 'e.g. name')}${field('valueColumn', 'Column with the value', s.valueColumn, 'e.g. value')}${field('where', 'Only rows where', s.where, 'all rows, or a condition in SQL: application = \'orders\'')}<p class="hint">The same table is read through each environment's connection, always read-only.</p>`)}
    ${box('Which one wins, strongest first', `${s.order.map((x, i) => `<div class="sc-order"><b>${i + 1}</b><span class="grow">${SOURCE_NAMES[x]}</span>${btn('sc-up', '↑', `Move up: ${SOURCE_NAMES[x]}`, { off: !i, data: `data-index="${i}"` })}${btn('sc-down', '↓', `Move down: ${SOURCE_NAMES[x]}`, { off: i === s.order.length - 1, data: `data-index="${i}"` })}</div>`).join('')}<p class="hint">Put this in the order your program uses. The last three follow Spring Boot.</p>`)}
    ${box('Secret values', `<p>Passwords, keys and tokens are hidden by their name. They are compared, but the page only says whether they are the same.</p>${field('hide', 'Also hide', s.hide, 'names, separated by commas: *.salt, *.pin')}<p class="hint">Values are kept only while the page is open, and are never saved or sent to Claude.</p>`)}</div>`;
}

// ---- the result
const titled = (p) => `Settings check${p.id === GENERAL ? '' : `: ${esc(p.name)}`}`;
function cellHtml(r, x, status) {
  if (x.state === 'none') return status === 'missing' ? '<b class="sc-absent">missing</b>' : '<span class="hint">none</span>';
  if (x.state === 'unknown') return '<span class="hint">not known</span>';
  return `${valueHtml(r, x)}<span class="hint sc-sub" title="${esc(x.file || '')}">${esc(x.label)}</span>`;
}
export function settingsRowsHtml(p) {
  const c = checkOf(p.id), { environments } = c.result, rows = shownSettings(c, p.settingsCheck.expected);
  if (!rows.length) return c.status === 'look' && !c.find.trim() ? '<p class="assert-pass">✓ Nothing is missing, and nothing differs that isn\'t meant to</p>' : '<p class="hint">No setting fits this filter.</p>';
  return `<div class="db-table lb-table sc-table" data-scroll="sc-rows"><table><thead><tr><th>Setting</th><th>Code default</th>${environments.map((e) => `<th title="${esc(`Profiles: ${e.profiles.join(', ')}`)}">${esc(e.name)}</th>`).join('')}<th>Result</th></tr></thead><tbody>${rows.slice(0, SHOWN).map(({ r, status }) => `<tr class="lb-row${r.name === c.open ? ' active' : ''}" data-action="sc-open" data-name="${esc(r.name)}"><td><span class="sc-value">${esc(r.name)}</span><span class="hint sc-sub" title="${esc(r.read?.file || '')}">${r.read ? esc(placeOf(r.read)) : status === 'unread' ? 'not found in the code' : ''}</span></td>
      <td>${r.fallbacks.length ? valueHtml(r, r.fallbacks[0]) : r.read ? '<span class="hint">none</span>' : ''}</td>${r.cells.map((x) => `<td>${cellHtml(r, x, status)}</td>`).join('')}<td class="sc-why"><b class="${LABELS[status][1]}">${esc(titleOf(r, status, environments))}</b><span class="hint sc-sub">${esc(whyOf(r, status, environments))}</span></td></tr>`).join('')}</tbody></table></div>${rows.length > SHOWN ? `<p class="hint">The first ${SHOWN} of ${rows.length.toLocaleString()}. Filter to see the others.</p>` : ''}`;
}
export function openSettingHtml(p) {
  const c = checkOf(p.id), s = settingsSetup(p.settingsCheck), r = c.result?.rows.find((x) => x.name === c.open); if (!r) return '';
  const { environments } = c.result, status = statusOf(r, s.expected), why = whyOf(r, status, environments);
  const where = (l) => { const names = [...new Set(l.cells.map((x) => x.label).filter(Boolean))]; return l.source === 'table' ? `Database table ${esc(s.table)}` : l.source === 'code' ? 'Default in the code' : names.length ? esc(names.join(', ')) : l.source === 'profile' ? 'File of the profile' : SOURCE_NAMES[l.source]; };
  const layers = r.layers.filter((l) => (l.source === 'table' ? s.table.trim() : l.source === 'file' ? s.environments.some((e) => e.file.trim()) : true));
  const places = [...new Map([r.read, ...r.cells.filter((x) => x.path && x.source !== 'code')].filter(Boolean).map((x) => [`${x.path}:${x.line}`, x])).values()];
  return `<div class="db-rule lb-open"><div class="spec-row wrap"><b class="mono">${esc(r.name)}</b><span class="${LABELS[status][1]}">${esc(titleOf(r, status, environments))}</span><span class="grow"></span>
      ${status === 'different' ? btn('sc-expected', 'Meant to differ', 'Leaves it out of what to look at, also next time') : status === 'expected' ? btn('sc-expected', 'Not meant to differ') : ''}${r.hidden ? '' : btn('sc-hide', 'Hide its value', 'Shows dots from now on. It is still compared')}${btn('sc-close', '✕', 'Close')}</div>${why ? `<p class="hint">${esc(why)}.</p>` : ''}
    <div class="db-table lb-table sc-table sc-layers"><table><thead><tr><th>Where, strongest first</th>${environments.map((e) => `<th>${esc(e.name)}</th>`).join('')}</tr></thead><tbody>${layers.map((l) => `<tr><td>${where(l)}</td>${l.cells.map((x) => `<td>${x.state === 'unknown' ? '<span class="hint">not read</span>' : x.state === 'none' ? '<span class="hint">none</span>' : x.wins ? `<span class="sc-wins">${valueHtml(r, x)}</span> <span class="sc-tag">wins</span>` : `<span class="hint">${valueHtml(r, x)}</span>`}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
    ${r.fallbacks.length > 1 ? `<p class="warn-text">⚠ The code has different defaults for it: ${r.fallbacks.map((x) => `${r.hidden ? 'one' : esc(x.value || '(empty)')} in ${esc(placeOf(x))}`).join(', ')}.</p>` : ''}
    ${places.length ? `<div class="spec-row wrap">${places.map((x) => btn('sc-place', `Open ${esc(placeOf(x))}`, x.file, { data: `data-path="${esc(x.path)}" data-line="${x.line}"` })).join('')}</div>` : ''}</div>`;
}
function resultHtml(p, c) {
  const r = c.result, { expected } = p.settingsCheck, all = r.rows.map((x) => statusOf(x, expected));
  const chips = FILTERS.map(([id, label]) => { const n = all.filter((x) => inFilter(x, id)).length; return n || id === 'look' || id === 'all' || id === c.status ? `<button class="btn-ghost small lb-chip" data-action="sc-status" data-status="${id}" aria-pressed="${c.status === id}">${label} <b>${n.toLocaleString()}</b></button>` : ''; }).join('');
  return `${r.warnings.map((w) => `<p class="warn-text">⚠ ${esc(w)}</p>`).join('')}<div class="spec-row wrap lb-filter">${chips}<span class="grow"></span><input type="text" id="sc-find" value="${esc(c.find)}" placeholder="Filter by name or value" aria-label="Filter by name or value" spellcheck="false" autocomplete="off"/></div>
    <div id="sc-rows">${settingsRowsHtml(p)}</div><div id="sc-open">${openSettingHtml(p)}</div>`;
}

export function settingsCheckPageHtml() {
  const p = currentPlace(), c = checkOf(p.id); if (c.draft || !p.settingsCheck) { c.draft ||= settingsSetup(p.settingsCheck); return setupHtml(p, c); }
  const r = c.result, at = r?.ok ? new Date(r.at).toLocaleTimeString([], { timeStyle: 'short' }) : '';
  return `<div class="sc-page"><div class="page-head jc-title"><h3>${titled(p)}</h3><span class="grow"></span>${btn('sc-edit', 'Edit', '', { off: !!c.run })}${r?.ok ? btn('sc-copy', 'Copy as text', 'The settings that are listed. Hidden values are left out') : ''}${c.run ? btn('sc-stop', 'Stop') : btn('sc-check', r ? 'Check again' : `${icon('play')} Check`, '', { cls: 'btn-primary' })}</div>
    <p class="hint">Nothing is changed: files and the database are only read.${at ? ` Checked at ${esc(at)}.` : ''} Variables set on a server itself aren't seen here.</p>
    ${c.run ? '<p class="hint" role="status">Reading the code, the files and the database…</p>' : !r ? `<p class="hint mono">${esc(folderOf(p, settingsSetup(p.settingsCheck)))}</p>` : r.ok ? resultHtml(p, c) : `<p class="error-text">${esc(r.error)}</p>`}</div>`;
}
