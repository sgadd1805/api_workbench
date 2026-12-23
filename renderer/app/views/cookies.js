// The table in the Cookies dialog (actions/cookies.js): a project's cookies by site.
import { esc } from '../../shared/html.js';

export function cookieTable(p) {
  const jar = p.cookieJar.filter((c) => c.expires == null || c.expires > Date.now()).sort((a, b) => a.domain.localeCompare(b.domain) || a.name.localeCompare(b.name));
  const held = p.cookies ? '<p class="mb-8 hint danger-text">The cookies below were saved by an earlier version, which sent them to every site. They aren\'t sent until you choose the site they are for.</p>' : '';
  if (!jar.length) return held || '<p class="mb-8 hint">No cookies yet. They are kept here when a response sets them.</p>';
  let site = null;
  const rows = jar.map((c) => {
    const name = (c.hostOnly ? '' : '.') + c.domain, first = name !== site; site = name;
    return `<tr><td>${first ? esc(name) : ''}</td><td><code>${esc(c.name)}</code></td><td class="cookie-value" title="${esc(c.value)}"><code>${esc(c.value)}</code></td>
      <td>${esc(c.path)}${c.secure ? ' · https only' : ''}</td><td>${c.expires == null ? 'until removed' : esc(new Date(c.expires).toLocaleString())}</td>
      <td><button class="btn-ghost" data-action="cookie-remove" data-pid="${esc(p.id)}" data-id="${esc(c.id)}" title="Remove ${esc(c.name)}" aria-label="Remove ${esc(c.name)}">✕</button></td></tr>`;
  }).join('');
  return `<div class="cookie-table"><table class="run-table"><thead><tr><th>Site</th><th>Name</th><th>Value</th><th>Path</th><th>Expires</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>${held}`;
}
