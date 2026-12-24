// The Swagger viewer's actions (views/swagger.js): opening documents, moving around in one, and making a request of an operation.
import { $, copyText } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { DB, S, saveDB, currentProject, allRequests, viewOpen } from '../store.js';
import { activeVars, resolve } from '../vars.js';
import { specAnalysis, forgetSpec } from '../openapi/registry.js';
import { operationCurl } from '../projectcommands.js';
import { currentDoc, docList, schemasLike, schemaKey, serversOf, signIn } from '../apidocs.js';
import { showing } from '../groups.js';
import { renderAll, renderPage, renderSideView, pageEl } from '../views/index.js';
import { swaggerItemHtml, swaggerListHtml } from '../views/swagger.js';
import { openMenu } from '../views/menu.js';
import { openModal } from '../modal.js';
import { openReq, setPage } from './core.js';
import { showView } from './panel.js';
import { attachSpec, requestForOperation } from './specs.js';

const api = window.electronAPI, W = S.swagger;
const choose = (id) => { if (W.id !== id) Object.assign(W, { id, at: null, filter: '' }); W.open.clear(); };

function openViewer() { if (!viewOpen('swagger')) showView('swagger'); if (!showing('swagger')) setPage('swagger'); }

// Reads a document again, or for the first time. One the project already has is read into the project. → its metadata, or null
export function readDoc(source, failed) {
  DB.settings.apiDocs ||= [];
  const p = currentProject(), mine = p?.specs.some((s) => s.source.location === source.location);
  return attachSpec(mine ? p : { specs: DB.settings.apiDocs }, source, failed);
}
export async function openDoc(source) {
  const meta = await readDoc(source); if (!meta) return;
  choose(meta.id); openViewer(); renderPage('swagger');
  const el = pageEl('swagger'); if (el) el.scrollTop = 0;
}

const itemsOf = (key) => [...(pageEl('swagger')?.querySelectorAll('.sw-item') || [])].filter((el) => el.dataset.key === key);
function toggle(key, open = !W.open.has(key)) {
  if (open === W.open.has(key)) return;
  if (open) W.open.add(key); else W.open.delete(key);
  for (const el of itemsOf(key)) { const had = el.contains(document.activeElement); el.outerHTML = swaggerItemHtml(key); if (had) itemsOf(key)[0]?.querySelector('.sw-head').focus(); }
  const all = pageEl('swagger')?.querySelector('[data-action="swagger-all"]'); if (all) all.textContent = W.open.size ? 'Close all' : 'Open all';
}

export function requestOf(key, meta = currentDoc()) {
  const p = currentProject(), op = meta && specAnalysis(meta.id)?.byKey.get(key); if (!op) return;
  if (!p) return notify('Create or select a project first: a request belongs to one', 'error');
  const had = allRequests(p).find((r) => r.spec?.specId === meta.id && r.spec.opKey === key);
  const r = had || requestForOperation(p, meta, op);
  saveDB(); openReq(r.id);
  const base = activeVars(p).baseUrl;
  notify(had ? 'Opened the request this project already has for it' : `Made a request in ${p.name}. It goes to {{baseUrl}}${base ? `, which is ${base}` : ''}.`, 'info', 7000);
}

export function copyCurl(key, meta = currentDoc()) {
  const a = meta && specAnalysis(meta.id), op = a?.byKey.get(key); if (!op) return;
  copyText(operationCurl(a, op, serversOf(a, meta.source)[0])); notify(`Copied as curl${signIn(a, op).length ? '. It reads the token from $AUTH_TOKEN.' : ''}`);
}
// Asks for a document's address.
export function askAddress(then) {
  const vars = activeVars(currentProject());
  openModal({ title: 'Open a Swagger or OpenAPI address', ok: 'Open', hint: 'The address of the document itself (JSON or YAML), not of the Swagger UI page. Spring serves it at /v3/api-docs or /v2/api-docs. {{variables}} from the active environment work.',
    fields: [{ key: 'url', label: 'Address', value: vars.baseUrl ? '{{baseUrl}}/v3/api-docs' : 'http://localhost:8080/v3/api-docs' }],
    onOk: (v) => {
      const location = resolve(v.url.trim(), activeVars(currentProject()));
      if (!/^https?:\/\//i.test(location)) return notify('Enter an http(s) address', 'error');
      then(location);
    } });
}
// Shows one operation on the viewer's page.
export function showOperation(key, meta) { choose(meta.id); openViewer(); renderPage('swagger'); swaggerActions['swagger-go']({ key }); }

export const swaggerActions = {
  'open-swagger'() { setPage('swagger'); },
  'swagger-icon'() { const open = viewOpen('swagger'); showView('swagger', { toggle: true }); if (!open && !showing('swagger')) setPage('swagger'); },
  'swagger-view'(d) { choose(d.id); openViewer(); renderPage('swagger'); },
  async 'swagger-file'() { const location = await api.specsPickFile(); if (location) openDoc({ type: 'file', location }); },
  'swagger-url'() { askAddress((location) => openDoc({ type: 'url', location })); },
  async 'swagger-reload'() { const meta = currentDoc(); if (!meta) return; forgetSpec(meta.id); const { project, opened } = docList(); if (await attachSpec({ specs: project.includes(meta) ? project : opened }, meta.source)) notify(`Read ${meta.title} again`); renderPage('swagger'); },
  'swagger-toggle'(d) { toggle(d.key); W.at = d.key; const list = $('sw-list'); if (list) list.innerHTML = swaggerListHtml(); },
  'swagger-go'(d) {
    W.at = d.key; if (!showing('swagger')) setPage('swagger');
    toggle(d.key, true);
    const list = $('sw-list'); if (list) list.innerHTML = swaggerListHtml();
    itemsOf(d.key)[0]?.scrollIntoView({ block: 'start' });
  },
  'swagger-all'() {
    const a = specAnalysis(currentDoc()?.id); if (!a) return;
    if (W.open.size) W.open.clear(); else for (const key of [...a.byKey.keys(), ...schemasLike(a).map((s) => schemaKey(s.name))]) W.open.add(key);
    renderPage('swagger');
  },
  'swagger-curl'(d) { copyCurl(d.key); },
  'swagger-request'(d) { requestOf(d.key); },
  'swagger-menu'(_d, el) {
    const meta = currentDoc(), p = currentProject(), { opened } = docList(), only = opened.includes(meta);
    openMenu([{ label: 'Read it again', hint: meta.source.type === 'url' ? 'from its address' : 'from disk', run: () => swaggerActions['swagger-reload']() },
      { label: `Copy ${meta.source.type === 'url' ? 'address' : 'path'}`, run: () => { copyText(meta.source.location); notify('Copied'); } }, { sep: true },
      ...(only ? [{ label: p ? `Add to ${p.name}` : 'Add to a project', hint: 'checks its requests', disabled: !p, run: async () => {
        const added = await attachSpec(p, meta.source); if (!added) return;
        drop(meta); W.id = added.id; renderAll(); notify(`${added.title} is now one of ${p.name}'s API specs`);
      } }, { label: 'Close this document', run: () => { drop(meta); choose(null); renderPage('swagger'); } }]
        : [{ label: 'Manage API specs…', run: () => setPage('specs') }])], el);
  },
};
function drop(meta) { DB.settings.apiDocs = DB.settings.apiDocs.filter((s) => s.id !== meta.id); forgetSpec(meta.id); api.specStoreDelete(meta.id); saveDB(); }

export function onSwaggerInput(el) {
  if (el.id !== 'sw-filter') return false;
  W.filter = el.value; $('sw-list').innerHTML = swaggerListHtml(); return true;
}
export function onSwaggerChange(el) {
  if (el.id !== 'sw-doc') return false;
  choose(el.value); renderPage('swagger'); renderSideView(); return true;
}
