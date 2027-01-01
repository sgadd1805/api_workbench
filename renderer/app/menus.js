// The menu bar's commands (main/menu.js shows them; actions/menubar.js runs them): File, Edit, Selection, View, Go, Run,
// Terminal and Help, as VS Code has them, with its keys. The ⌘K palette and the list of shortcuts come from here too.
//   { id, label, key | [Windows and Linux, macOS], run: action or [action, data], when: what must be true of the state, on: what ticks it }
//   own: another handler (events.js, the editor, the terminal) has this key, and the menu only shows it
//   role: the system does it. listed: false keeps it out of the palette, which has it under another name.
// No DOM here. A state is what menuState() in actions/menubar.js returns.
import { baseName, dirName } from './files.js';
import { MAX_GROUPS } from './groups.js';

const SEP = { sep: true };
const c = (id, label, run, more = {}) => ({ id, label, run, ...more });
const ed = (id, label, name, more = {}) => c(id, label, ['editor-do', { name }], { when: 'writable', editor: true, ...more });
const VIEW_KEYS = { files: 'Mod+Shift+E', search: 'Mod+Shift+F', git: 'Ctrl+Shift+G', run: 'Mod+Shift+D' }, OWN_VIEW = { search: 1, git: 1 };
const short = (p) => { const dir = baseName(dirName(p)); return dir ? `${baseName(p)}  (${dir})` : baseName(p); };

// lists: { projects: [{ id, name, codeFolder }], recent: [path], tasks: [{ id, name, running }], views: [[id, title]] }
export function menus({ projects = [], recent = [], tasks = [], views = [] } = {}) {
  const view = ([id, title]) => c(`view-${id}`, title, ['open-view', { view: id }], { key: VIEW_KEYS[id], own: !!OWN_VIEW[id], listed: false });
  const first = views.filter(([id]) => VIEW_KEYS[id]), rest = views.filter(([id]) => !VIEW_KEYS[id]);
  const folders = projects.filter((p) => p.codeFolder);
  return [
    { label: 'File', items: [
      c('new-text', 'New Text File', 'file-new-text', { key: 'Mod+N' }), c('new-file', 'New File in the Project…', 'ft-new-file', { when: 'folder' }), c('new-request', 'New Request', 'new-tab', { when: 'project', listed: false }), SEP,
      c('open-file', 'Open File…', 'file-open', { key: 'Mod+O' }), c('open-folder', 'Open Folder…', 'folder-open'),
      { label: 'Open Recent', items: [c('reopen', 'Reopen Closed Tab', 'tab-reopen', { key: 'Mod+Shift+T', when: 'closed' }), SEP,
        ...folders.slice(0, 12).map((p) => c(`folder:${p.id}`, `${p.name}  (${p.codeFolder})`, ['project-switch', { id: p.id }], { listed: false })), ...(folders.length ? [SEP] : []),
        ...recent.map((p) => c(`file:${p}`, short(p), ['file-recent', { path: p }], { listed: false })), ...(recent.length ? [SEP] : []),
        c('clear-recent', 'Clear Recently Opened Files', 'recent-clear', { when: 'recent' })] }, SEP,
      c('save', 'Save', 'file-save', { key: 'Mod+S', own: true, when: 'writable' }), c('save-as', 'Save As…', 'file-save-as', { key: 'Mod+Shift+S', when: 'writable' }),
      c('save-all', 'Save All', 'file-save-all', { key: [null, 'Alt+Mod+S'], when: 'anyDirty' }), c('auto-save', 'Auto Save', 'auto-save', { on: 'autoSave' }), SEP,
      { label: 'Preferences', items: [c('settings', 'Settings…', 'open-settings', { key: 'Mod+,', listed: false }), c('shortcuts', 'Keyboard Shortcuts', 'shortcuts', { listed: false }), c('bar', 'Pages in the Left Bar…', 'bar-icons', { listed: false }),
        { label: 'Theme', items: [['system', 'As the System'], ['dark', 'Dark'], ['light', 'Light']].map(([v, label]) => c(`theme-${v}`, label, ['theme-set', { theme: v }], { on: `theme-${v}`, listed: false })) }] }, SEP,
      c('revert', 'Revert File', 'file-revert', { when: 'dirty' }), c('close-tab', 'Close Tab', 'tab-close', { key: 'Mod+W', own: true, when: 'tab' }), c('close-window', 'Close Window', ['window-do', { what: 'close' }], { key: 'Mod+Shift+W' }), { ...SEP, not: 'mac' },
      c('quit', 'Exit', ['window-do', { what: 'quit' }], { not: 'mac' }),
    ] },
    { label: 'Edit', items: [
      c('undo', 'Undo', ['edit-do', { name: 'undo' }], { key: 'Mod+Z', own: true, listed: false }), c('redo', 'Redo', ['edit-do', { name: 'redo' }], { key: ['Ctrl+Y', 'Mod+Shift+Z'], own: true, listed: false }), SEP,
      { id: 'cut', label: 'Cut', role: 'cut' }, { id: 'copy', label: 'Copy', role: 'copy' }, { id: 'paste', label: 'Paste', role: 'paste' }, SEP,
      ed('find', 'Find', 'find', { key: 'Mod+F', when: 'editor' }), ed('replace', 'Replace', 'replace', { key: ['Ctrl+H', 'Alt+Mod+F'] }), SEP,
      c('find-files', 'Find in Files', 'file-search', { key: 'Mod+Shift+F', own: true, when: 'folder', listed: false }), c('replace-files', 'Replace in Files', 'file-replace', { key: 'Mod+Shift+H', when: 'folder' }), SEP,
      ed('comment', 'Toggle Line Comment', 'toggleLineComment', { key: 'Mod+/' }), ed('comment-block', 'Toggle Block Comment', 'toggleBlockComment', { key: 'Shift+Alt+A' }),
    ] },
    { label: 'Selection', items: [
      c('select-all', 'Select All', ['edit-do', { name: 'selectAll' }], { key: 'Mod+A', own: true, listed: false }), ed('expand', 'Expand Selection', 'expand', { key: ['Shift+Alt+Right', 'Ctrl+Shift+Mod+Right'], when: 'editor' }), ed('shrink', 'Shrink Selection', 'shrink', { key: ['Shift+Alt+Left', 'Ctrl+Shift+Mod+Left'], when: 'editor' }), SEP,
      ed('copy-up', 'Copy Line Up', 'copyLineUp', { key: 'Shift+Alt+Up' }), ed('copy-down', 'Copy Line Down', 'copyLineDown', { key: 'Shift+Alt+Down' }), ed('move-up', 'Move Line Up', 'moveLineUp', { key: 'Alt+Up' }), ed('move-down', 'Move Line Down', 'moveLineDown', { key: 'Alt+Down' }), ed('duplicate', 'Duplicate Selection', 'duplicate'), SEP,
      ed('caret-up', 'Add Cursor Above', 'addCursorAbove', { key: ['Ctrl+Alt+Up', 'Alt+Mod+Up'], when: 'editor' }), ed('caret-down', 'Add Cursor Below', 'addCursorBelow', { key: ['Ctrl+Alt+Down', 'Alt+Mod+Down'], when: 'editor' }), ed('caret-ends', 'Add Cursors to Line Ends', 'caretsAtLineEnds', { key: 'Shift+Alt+I', when: 'editor' }),
      ed('next-same', 'Add Next Occurrence', 'selectNextOccurrence', { key: 'Mod+D', when: 'editor' }), ed('prev-same', 'Add Previous Occurrence', 'selectPrevious', { when: 'editor' }), ed('all-same', 'Select All Occurrences', 'selectSelectionMatches', { key: 'Mod+Shift+L', when: 'editor' }),
    ] },
    { label: 'View', items: [
      c('palette', 'Command Palette…', 'palette', { key: 'Mod+Shift+P', own: true, listed: false }), SEP,
      { label: 'Appearance', items: [
        c('fullscreen', 'Full Screen', ['window-do', { what: 'fullscreen' }], { key: ['F11', 'Ctrl+Mod+F'] }), c('zen', 'Zen Mode', 'zen', { on: 'zen' }), SEP,
        c('sidebar', 'Side Bar', 'bar-toggle', { key: 'Mod+B', own: true, on: 'sidebar', listed: false }), c('side-panel', 'Right Side Panel', 'side-toggle', { key: 'Mod+\\', own: true, on: 'sidePanel', listed: false }), c('panel', 'Bottom Panel', 'panel-toggle', { key: 'Mod+J', own: true, on: 'panel' }),
        c('status', 'Status Bar', 'status-toggle', { on: 'statusBar' }), c('session', 'Session Toolbar', 'session-toggle', { on: 'session', listed: false }), SEP,
        c('zoom-in', 'Zoom In', ['zoom-by', { by: 0.1 }], { key: 'Mod+=', listed: false }), c('zoom-out', 'Zoom Out', ['zoom-by', { by: -0.1 }], { key: 'Mod+-', listed: false }), c('zoom-reset', 'Reset Zoom', 'zoom-reset', { key: 'Mod+0', listed: false })] },
      { label: 'Editor Layout', items: [c('split', 'Split: Move Tab to a New Side', 'tab-split', { when: 'canSplit' }), c('across', 'Move Tab to the Next Side', 'tab-across', { when: 'canCross' }), c('join', 'Join All Sides', 'groups-join', { when: 'side-2' }), SEP,
        c('tab-window', 'Move Tab to Its Own Window', 'tab-window', { when: 'canPopOut' }), c('tabs-home', 'Bring All Tabs Back to the Main Window', 'tabs-home', { when: 'poppedOut' }), SEP,
        ...Array.from({ length: MAX_GROUPS }, (_, i) => c(`side-${i + 1}`, `Go to Side ${i + 1}`, ['side-focus', { i }], { key: `Mod+${i + 1}`, own: true, when: `side-${Math.max(2, i + 1)}` }))] }, SEP,
      ...first.map(view), { label: 'More Views', items: rest.map(view) }, SEP,
      c('terminal', 'Terminal', 'term-toggle', { key: 'Ctrl+`', own: true, listed: false }), c('logs', 'Logs', ['panel-tab', { tab: 'logs' }], { key: 'Mod+Shift+U', listed: false }), c('messages', 'Messages', ['panel-tab', { tab: 'messages' }], { listed: false }), SEP,
      c('wrap', 'Word Wrap', 'wrap-toggle', { key: 'Alt+Z', on: 'wrap', listed: false }),
    ] },
    { label: 'Go', items: [
      c('back', 'Back', 'go-back', { key: ['Alt+Left', 'Ctrl+-'], when: 'back' }), c('forward', 'Forward', 'go-forward', { key: ['Alt+Right', 'Ctrl+Shift+-'], when: 'forward' }), c('last-edit', 'Last Edit Location', 'go-last-edit', { when: 'edited' }), c('tab-history', 'Tab History…', 'tab-history', { key: 'Ctrl+Alt+H' }), SEP,
      c('next-tab', 'Next Tab', ['tab-step', { by: 1 }], { key: 'Ctrl+Tab', own: true, when: 'tab' }), c('prev-tab', 'Previous Tab', ['tab-step', { by: -1 }], { key: 'Ctrl+Shift+Tab', own: true, when: 'tab' }), SEP,
      c('go-file', 'Go to File…', 'file-find', { key: 'Mod+P', own: true, listed: false }), c('go-symbol', 'Go to Symbol in File…', 'go-symbol', { key: 'Mod+Shift+O', when: 'editor' }), c('go-line', 'Go to Line/Column…', 'go-line', { key: 'Ctrl+G', when: 'editor' }),
      ed('bracket', 'Go to Bracket', 'cursorMatchingBracket', { key: 'Mod+Shift+\\', when: 'editor' }), SEP,
      c('next-change', 'Next Change in the Diff', ['change-step', { by: 1 }], { key: 'F7', own: true, when: 'diff' }), c('prev-change', 'Previous Change in the Diff', ['change-step', { by: -1 }], { key: 'Shift+F7', own: true, when: 'diff' }),
    ] },
    { label: 'Run', items: [
      c('send', 'Send Request', 'send-now', { key: 'Mod+Enter', own: true, when: 'request' }), c('runner', 'Run Collection…', 'open-runner', { listed: false }), c('load', 'Load Test…', 'open-load', { listed: false }), SEP,
      c('run-file', 'Run Active File', 'run-file', { key: 'Ctrl+F5', when: 'runnable', listed: false }), c('commands', 'Project Commands', ['open-view', { view: 'commands' }], { listed: false }), SEP,
      ...tasks.slice(0, 20).map((t) => c(`task:${t.id}`, t.name, [t.running ? 'list-stop' : 'list-start', { id: t.id }], { on: `task:${t.id}`, listed: false })), ...(tasks.length ? [SEP] : []),
      c('tasks', 'Tasks and Logs', 'open-tasks', { listed: false }),
    ] },
    { label: 'Terminal', items: [
      c('term-new', 'New Terminal', 'term-new', { key: 'Ctrl+Shift+`' }), c('term-split', 'Split Terminal', 'term-split-new', { key: 'Ctrl+Shift+5' }), c('term-outside', "Open the System's Terminal", 'term-external'), SEP,
      c('run-task', 'Run Task…', 'open-tasks', { listed: false }), c('run-active', 'Run Active File', 'run-file', { when: 'runnable' }), c('run-selected', 'Run Selected Text', 'run-selected', { when: 'editor' }),
    ] },
    { label: 'Help', items: [
      c('all-commands', 'Show All Commands', 'palette', { listed: false }), c('keys', 'Keyboard Shortcuts Reference', 'shortcuts', { listed: false }), c('docs', 'Documentation', 'help-docs'), SEP,
      c('report', 'Report an Issue', 'help-report'), c('updates', 'Check for Updates…', 'update-check'), SEP,
      c('devtools', 'Toggle Developer Tools', ['window-do', { what: 'devtools' }], { key: ['Ctrl+Shift+I', 'Alt+Mod+I'] }), c('process', 'Performance', 'open-performance', { listed: false }), { ...SEP, not: 'mac' }, c('about', 'About', ['window-do', { what: 'about' }], { not: 'mac' }),
    ] },
  ];
}

export const commandsOf = (list) => list.flatMap((x) => (x.items ? commandsOf(x.items) : x.sep ? [] : [x]));
export const keyOf = (x, mac) => (Array.isArray(x.key) ? x.key[mac ? 1 : 0] : x.key) || '';
const usable = (x, state) => !x.when || !!state[x.when];

// What main/menu.js needs of it.
export function forSystem(list, state, mac) {
  return list.filter((x) => !(mac && x.not === 'mac')).map((x) => {
    if (x.sep) return SEP;
    if (x.items) return { label: x.label, items: forSystem(x.items, state, mac) };
    if (x.role) return { id: x.id, label: x.label, role: x.role };
    const key = keyOf(x, mac).replace('Mod', 'CommandOrControl');
    // & would underline the next letter on Windows.
    return { id: x.id, label: mac ? x.label : x.label.replace(/&/g, '&&'), ...(key && { key }), enabled: usable(x, state), ...(x.on && { checked: !!state[x.on] }) };
  });
}

// 'Mod+Shift+S' as people read it
const SIGNS = { Mod: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧' }, ARROWS = { Left: '←', Right: '→', Up: '↑', Down: '↓' };
export function keyLabel(key, mac) {
  if (!key) return '';
  const parts = key.split('+').map((p) => ARROWS[p] || p);
  if (!mac) return parts.map((p) => (p === 'Mod' ? 'Ctrl' : p)).join('+');
  const order = ['Ctrl', 'Alt', 'Shift', 'Mod'], last = parts.pop();
  return order.filter((m) => parts.includes(m)).map((m) => SIGNS[m]).join('') + last;
}

const CODE = { '`': 'Backquote', '/': 'Slash', '\\': 'Backslash', '-': 'Minus', '=': 'Equal', ',': 'Comma' };
const codeOf = (k) => CODE[k] || (/^\d$/.test(k) ? `Digit${k}` : /^[A-Z]$/.test(k) ? `Key${k}` : '');
// Is this the key that was pressed? With Shift or Alt the letter a key gives can be another one, so then its place on the keyboard counts.
export function pressed(key, e, mac) {
  if (!key || e.isComposing) return false;
  const parts = key.split('+'), k = parts.pop(), has = (m) => parts.includes(m);
  const ctrl = has('Ctrl') || (!mac && has('Mod')), meta = mac && has('Mod');
  if (e.ctrlKey !== ctrl || e.metaKey !== meta || e.altKey !== has('Alt') || e.shiftKey !== has('Shift')) return false;
  if (!mac && e.getModifierState?.('AltGraph')) return false;
  if (/^(Left|Right|Up|Down)$/.test(k)) return e.key === `Arrow${k}`;
  if (k.length > 1) return e.key === k;
  return e.key.toUpperCase() === k || ((e.shiftKey || e.altKey) && e.code === codeOf(k));
}
// The command a key means, for keys that belong to the menus. inEditor: pressed in a file; elsewhere keys that change text are left alone.
export function commandFor(list, e, { mac, state, inEditor }) {
  return commandsOf(list).find((x) => x.key && !x.own && !x.role && (inEditor || !x.editor) && usable(x, state) && pressed(keyOf(x, mac), e, mac)) || null;
}

// How a file is run, by what its name ends in → the command line, or ''. shell: the shell's name, for its way of quoting.
const RUN = { js: 'node', mjs: 'node', cjs: 'node', ts: 'node', mts: 'node', py: ['python', 'python3'], sh: 'bash', bash: 'bash', zsh: 'zsh', rb: 'ruby', pl: 'perl', php: 'php', lua: 'lua', java: 'java', go: 'go run', ps1: ['powershell -File', 'pwsh -File'], jsh: 'jshell', r: 'Rscript', swift: 'swift', kts: 'kotlinc -script' };
export const canRun = (path) => Object.hasOwn(RUN, baseName(path).split('.').slice(1).pop()?.toLowerCase() || '');
export function runLine(path, { shell = '', windows = false } = {}) {
  if (!canRun(path)) return '';
  const how = RUN[path.split('.').pop().toLowerCase()], by = Array.isArray(how) ? how[windows ? 0 : 1] : how;
  const quoted = /cmd/.test(shell) ? `"${path}"` : /powershell|pwsh/.test(shell) ? `'${path.replace(/'/g, "''")}'` : `'${path.replace(/'/g, "'\\''")}'`;
  return `${by} ${quoted}`;
}
