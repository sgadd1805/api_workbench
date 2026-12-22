// One terminal's screen: xterm.js with its size, search and links. Loaded once a terminal is shown (terminal.js).
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';

const mac = navigator.platform.startsWith('Mac');
export const LINES = 10_000; // kept above the visible ones

const DARK = { black: '#3b3b3b', red: '#f07178', green: '#7ecf7e', yellow: '#e6c07b', blue: '#61afef', magenta: '#c792ea', cyan: '#56c8d8', white: '#d0d0d0', brightBlack: '#7f7f7f', brightRed: '#ff8f8f', brightGreen: '#a5e6a5', brightYellow: '#ffd98e', brightBlue: '#8cc8ff', brightMagenta: '#dcb0ff', brightCyan: '#86e1ee', brightWhite: '#ffffff' };
const LIGHT = { black: '#24292f', red: '#b42318', green: '#1a7f37', yellow: '#8a5a00', blue: '#0969da', magenta: '#8250df', cyan: '#0e7490', white: '#6e7781', brightBlack: '#57606a', brightRed: '#cf222e', brightGreen: '#116329', brightYellow: '#7a4b00', brightBlue: '#0550ae', brightMagenta: '#6639ba', brightCyan: '#0b5c70', brightWhite: '#24292f' };
export function themeNow() {
  const style = getComputedStyle(document.documentElement), get = (name) => style.getPropertyValue(name).trim(), background = get('--term-bg');
  const light = parseInt(background.slice(1, 3), 16) > 128;
  return { ...(light ? LIGHT : DARK), background, foreground: get('--text'), cursor: get('--accent'), cursorAccent: background, selectionBackground: light ? '#add6ff' : '#264f78' };
}

// A path in the output, with a line if it says one: src/Order.java:42 or C:\work\a.txt
const PATH = /(?:[A-Za-z]:[\\/]|~?[\\/])?(?:[\w.@+-]+[\\/])*[\w.@+-]*\w\.[A-Za-z]\w{0,9}(?::\d+)?/g;
export function pathsIn(text) {
  return [...text.matchAll(PATH)].flatMap((m) => {
    const [, path, line] = /^(.*?)(?::(\d+))?$/.exec(m[0]);
    // A bare name counts only with a line; a web address has its own link.
    return (/[\\/]/.test(path) || line) && !/\w:\/\/\S*$/.test(text.slice(0, m.index)) ? [{ index: m.index, text: m[0], path, line: Number(line) || 0 }] : [];
  });
}

// on: { input(text), size(cols, rows), folder(path), key(event) → false when the app takes the key, open(url), openPath(path, line), busy() }
export function createScreen(on) {
  const term = new Terminal({ scrollback: LINES, fontFamily: 'Menlo, Consolas, "DejaVu Sans Mono", monospace', fontSize: 12, lineHeight: 1.15, theme: themeNow(), allowProposedApi: true, macOptionIsMeta: false, minimumContrastRatio: 4.5, linkHandler: { activate: (e, url) => follow(e, () => on.open(url)) } });
  const fit = new FitAddon(), search = new SearchAddon();
  const follow = (e, go) => { if (mac ? e.metaKey : e.ctrlKey) go(); };
  term.loadAddon(fit); term.loadAddon(search);
  term.loadAddon(new WebLinksAddon((e, url) => follow(e, () => on.open(url))));
  term.registerLinkProvider({ provideLinks(y, done) {
    const line = term.buffer.active.getLine(y - 1)?.translateToString(true) || '';
    done(pathsIn(line).map((p) => ({ text: p.text, range: { start: { x: p.index + 1, y }, end: { x: p.index + p.text.length, y } }, activate: (e) => follow(e, () => on.openPath(p.path, p.line)) })));
  } });
  term.attachCustomKeyEventHandler((e) => e.type !== 'keydown' || on.key(e));
  term.onData(on.input);
  term.onResize(({ cols, rows }) => on.size(cols, rows));
  // Where the shell says it is: its prompt on Windows (main/terminal.js), or a shell set up to tell (OSC 7).
  term.parser.registerOscHandler(9, (data) => { if (!data.startsWith('9;')) return false; on.folder(data.slice(2).replace(/^"|"$/g, '')); return true; });
  term.parser.registerOscHandler(7, (data) => { try { const u = new URL(data); if (u.protocol === 'file:') on.folder(decodeURIComponent(u.pathname).replace(/^\/([A-Za-z]:)/, '$1')); } catch { /* not a folder */ } return true; });
  return {
    term,
    find: (text, back) => (back ? search.findPrevious(text, FOUND) : search.findNext(text, { ...FOUND, incremental: true })),
    findNext: (text) => search.findNext(text, FOUND),
    endFind: () => { search.clearDecorations(); },
    fit() { const d = fit.proposeDimensions(); if (d && d.cols > 1 && d.rows > 0 && (d.cols !== term.cols || d.rows !== term.rows)) term.resize(d.cols, d.rows); },
  };
}
const FOUND = { decorations: { matchBackground: '#8a6d1a', matchOverviewRuler: '#e6c07b', activeMatchBackground: '#d18616', activeMatchColorOverviewRuler: '#d18616' } };
