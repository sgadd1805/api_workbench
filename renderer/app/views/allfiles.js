// The All files page: its bar, the list of files on the left and the long page itself. It keeps its elements between
// redraws of the app; actions/allfiles.js decides what is read and drawn.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { scrollButtons } from '../autoscroll.js';
import { baseName, dirName } from '../files.js';
import { CHUNK, LINE, LONGEST, pieces, lineEnd } from '../allfiles.js';
import { noFolderHtml } from './files.js';

let mount = () => {};
export const onAllFilesPage = (fn) => { mount = fn; };
export function drawAllFiles(host) {
  const none = noFolderHtml();
  if (none) { host.innerHTML = `<h2>All files</h2>${none}`; return; }
  mount(host);
}

const b = (action, name, title) => `<button class="row-btn" data-action="${action}" title="${title}" aria-label="${title}">${icon(name)}</button>`;
export function pageHtml({ include, exclude }) {
  return `<div class="gp-bar af-bar">
      <input type="text" id="af-include" placeholder="Only: src, *.java" title="Folders and names to show, with commas between them. * stands for anything." aria-label="Only these folders and names" spellcheck="false" value="${esc(include)}"/>
      <input type="text" id="af-exclude" placeholder="Not: test, *.min.js" title="Folders and names to leave out, with commas between them" aria-label="Leave out these folders and names" spellcheck="false" value="${esc(exclude)}"/>
      <span class="hint af-count"></span><span class="grow"></span>
      ${b('af-prev', 'chevron-up', 'Previous file (Shift+F7)')}${b('af-next', 'chevron-down', 'Next file (F7)')}${scrollButtons('allfiles')}</div>
    <div class="af-body"><div class="af-list" tabindex="0" role="listbox" aria-label="Files"><div class="af-list-all"></div></div>
      <div class="af-scroll" tabindex="0" aria-label="All files, one after another"><div class="af-all"></div></div></div>
    <p class="hint gp-pad af-none" hidden></p>`;
}

export const ROW = 24;
export const rowHtml = (f, i, now) => `<div class="af-row${now ? ' active' : ''}" role="option" aria-selected="${now}" style="top:${i * ROW}px" data-action="af-go" data-path="${esc(f.path)}" title="${esc(f.path)}"><span>${esc(baseName(f.path))}</span><span class="hint">${esc(dirName(f.path))}</span></div>`;

export const headHtml = (f) => `<button class="af-head" data-action="af-open" data-path="${esc(f.path)}" title="Open in the editor">${icon('file')}<span class="hint">${esc(dirName(f.path) ? `${dirName(f.path)}/` : '')}</span><b>${esc(baseName(f.path))}</b>
  <span class="hint af-size">${f.lines ? `${f.lines.toLocaleString()} ${f.lines === 1 ? 'line' : 'lines'}` : ''}</span></button>`;

// text: { text, starts, spans }
export function chunkHtml({ text, starts, spans }, k) {
  let out = '';
  for (let i = k * CHUNK; i < Math.min(starts.length, (k + 1) * CHUNK); i++) {
    const from = starts[i], end = lineEnd(text, starts, i), to = Math.min(end, from + LONGEST);
    out += `<div class="af-line" data-n="${i + 1}">${pieces(text, from, to, spans).map(([t, cls]) => (cls ? `<span class="${cls}">${esc(t)}</span>` : esc(t))).join('')}${to < end ? `<i class="hint"> … ${(end - to).toLocaleString()} more characters</i>` : ''}</div>`;
  }
  return out;
}
export const chunkTop = (k) => k * CHUNK * LINE;
