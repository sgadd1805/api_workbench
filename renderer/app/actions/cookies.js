// Project → Cookies…: the project's cookies by site, adding some by hand, and choosing the site of cookies saved
// before they had one (cookies.js).
import { notify } from '../../shared/notify.js';
import { saveDB, project, currentProject } from '../store.js';
import { renderAll } from '../views/index.js';
import { cookieTable } from '../views/cookies.js';
import { openModal } from '../modal.js';
import { undoable } from '../undo.js';
import { projectHosts, assignCookies } from '../cookies.js';

function openCookies(p, typed = {}) {
  const held = p.cookies;
  openModal({ title: 'Cookies: ' + p.name, wide: true, ok: held ? 'Use for this site' : 'Add', html: cookieTable(p),
    hint: 'Each cookie only goes to the site that set it. A request that sets its own Cookie header sends that instead.',
    fields: [
      { key: 'site', label: held ? 'Site these older cookies are for' : 'Add cookies for a site, e.g. api.example.com (.example.com includes its subdomains)', value: typed.site || '', suggest: projectHosts(p) },
      { key: 'cookies', label: 'Cookies, e.g. a=1; b=2', value: typed.cookies ?? held }],
    ...(held ? { danger: { label: 'Discard older cookies', run: () => undoable('Discarded the older cookies', () => { project(p.id).cookies = ''; }) } }
      : p.cookieJar.length && { danger: { label: 'Remove all', run: () => undoable(`Removed all cookies of "${p.name}"`, () => { project(p.id).cookieJar = []; }) } }),
    onOk: (v) => {
      if (!v.cookies.trim() && !v.site.trim()) return;
      if (!v.cookies.trim() || !assignCookies(p, v.site, v.cookies)) { notify(v.cookies.trim() ? 'Enter a site, such as api.example.com' : 'Enter the cookies, such as a=1; b=2', 'error'); return openCookies(p, v); }
      if (held) p.cookies = ''; // edited or not, they have their site now
      saveDB(); renderAll(); openCookies(p);
    } });
}

export const cookieActions = {
  'open-cookies'(d) { const p = d?.id ? project(d.id) : currentProject(); if (p) openCookies(p); else notify('Create a project first', 'error'); },
  'cookie-remove'(d) {
    const p = project(d.pid); if (!p) return;
    p.cookieJar = p.cookieJar.filter((c) => c.id !== d.id);
    saveDB(); renderAll(); openCookies(p);
  },
};
