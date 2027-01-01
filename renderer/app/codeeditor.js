// The file editor: CodeMirror 6, straight from node_modules (the import map is in index.html). Loaded with the first file
// that opens, so nothing else in the app waits for it or needs a DOM.
import { EditorState, EditorSelection, Compartment, Prec } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, drawSelection, dropCursor, rectangularSelection, crosshairCursor } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, isolateHistory, indentWithTab, undo, redo, selectAll, selectParentSyntax, toggleLineComment, toggleBlockComment, moveLineUp, moveLineDown, copyLineUp, copyLineDown, addCursorAbove, addCursorBelow, cursorMatchingBracket } from '@codemirror/commands';
import { search, searchKeymap, highlightSelectionMatches, openSearchPanel, selectNextOccurrence, selectSelectionMatches, SearchCursor } from '@codemirror/search';
import { HighlightStyle, syntaxHighlighting, StreamLanguage, LanguageDescription, LanguageSupport, bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit, ensureSyntaxTree } from '@codemirror/language';
import { autocompletion, completionKeymap, completeAnyWord, closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { tags as t } from '@lezer/highlight';
import { baseName, indentOf } from './files.js';
import { isMarkdown, isImage, stem, wikiName, propertiesEnd } from './mdlinks.js';
import { obsidian } from './mdrender.js';
import { liveView } from './mdlive.js';
import { queryMarks } from './querymarks.js';
import { highlightTree } from '@lezer/highlight';

// ---- languages, each loaded when a file needs it: [name, what a file name looks like, load()]
const old = (file, mode) => () => import(`@codemirror/legacy-modes/mode/${file}`).then((m) => StreamLanguage.define(m[mode]));
const LANGUAGES = [
  ['Java', /\.java$/i, () => import('@codemirror/lang-java').then((m) => m.java())],
  ['TypeScript', /\.[cm]?tsx?$/i, (name) => import('@codemirror/lang-javascript').then((m) => m.javascript({ typescript: true, jsx: /x$/i.test(name) }))],
  ['JavaScript', /\.[cm]?jsx?$/i, () => import('@codemirror/lang-javascript').then((m) => m.javascript({ jsx: true }))],
  ['JSON', /\.(json|json5|jsonc|webmanifest|har)$|^\.(babelrc|eslintrc|prettierrc)$/i, () => import('@codemirror/lang-json').then((m) => m.json())],
  ['Markdown', /\.(md|markdown|mdx)$/i, () => import('@codemirror/lang-markdown').then((m) => m.markdown({ base: m.markdownLanguage, extensions: obsidian, codeLanguages: byName }))],
  ['YAML', /\.ya?ml$/i, () => import('@codemirror/lang-yaml').then((m) => m.yaml())],
  ['XML', /\.(xml|xsd|xslt?|wsdl|svg|pom|csproj|props|targets|plist|fxml)$/i, () => import('@codemirror/lang-xml').then((m) => m.xml())],
  ['HTML', /\.(html?|vue|svelte|jsp|ftl)$/i, () => import('@codemirror/lang-html').then((m) => m.html())],
  ['CSS', /\.(css|scss|less)$/i, () => import('@codemirror/lang-css').then((m) => m.css())],
  ['SQL', /\.(sql|ddl|psql)$/i, () => import('@codemirror/lang-sql').then((m) => m.sql({ dialect: m.PostgreSQL }))],
  ['Python', /\.pyi?$/i, () => import('@codemirror/lang-python').then((m) => m.python())],
  ['Kotlin', /\.kts?$/i, old('clike.js', 'kotlin')], ['C', /\.[ch]$/i, old('clike.js', 'c')], ['C++', /\.(cc|cpp|cxx|hh|hpp)$/i, old('clike.js', 'cpp')],
  ['C#', /\.cs$/i, old('clike.js', 'csharp')], ['Scala', /\.(scala|sbt)$/i, old('clike.js', 'scala')],
  ['Groovy', /\.(groovy|gradle)$|^Jenkinsfile/i, old('groovy.js', 'groovy')], ['Go', /\.go$/i, old('go.js', 'go')], ['Rust', /\.rs$/i, old('rust.js', 'rust')],
  ['Ruby', /\.rb$|^(Gemfile|Rakefile)$/i, old('ruby.js', 'ruby')], ['Swift', /\.swift$/i, old('swift.js', 'swift')], ['Lua', /\.lua$/i, old('lua.js', 'lua')], ['Perl', /\.p[lm]$/i, old('perl.js', 'perl')],
  ['Shell', /\.(sh|bash|zsh|ksh|env)$|^(\.env(\..*)?|\.?(bash|zsh)rc|\.profile|gradlew|mvnw)$/i, old('shell.js', 'shell')], ['PowerShell', /\.ps[md]?1$/i, old('powershell.js', 'powerShell')],
  ['Properties', /\.(properties|ini|cfg|conf|editorconfig)$|^\.(editorconfig|gitconfig|npmrc)$/i, old('properties.js', 'properties')], ['TOML', /\.toml$/i, old('toml.js', 'toml')],
  ['Dockerfile', /^(Dockerfile|Containerfile)|\.dockerfile$/i, old('dockerfile.js', 'dockerFile')], ['Protobuf', /\.proto$/i, old('protobuf.js', 'protobuf')], ['Diff', /\.(diff|patch)$/i, old('diff.js', 'diff')],
];
// ```js, ```java …: a language by its name, or by what its files end in
const NAMES = { node: 'JavaScript', shell: 'Shell', console: 'Shell', golang: 'Go', docker: 'Dockerfile', csharp: 'C#', postgres: 'SQL', postgresql: 'SQL' }, described = new Map();
function byName(name) {
  const n = name.toLowerCase(), l = n && (LANGUAGES.find(([x]) => x.toLowerCase() === (NAMES[n] || n).toLowerCase()) || LANGUAGES.find(([, re]) => re.test(`x.${n}`))); if (!l || l[0] === 'Markdown') return null;
  if (!described.has(l[0])) described.set(l[0], LanguageDescription.of({ name: l[0], load: async () => { const r = await l[2](`x.${n}`); return r instanceof LanguageSupport ? r : new LanguageSupport(r); } }));
  return described.get(l[0]);
}
const languageOf = (path) => LANGUAGES.find(([, re]) => re.test(baseName(path)));
export const languageName = (path) => languageOf(path)?.[0] || 'Plain text';

// ---- looks: the app's own colours, so both themes work
const colours = HighlightStyle.define([
  { tag: [t.keyword, t.bool, t.modifier, t.operatorKeyword, t.controlKeyword], color: 'var(--json-bool)' },
  { tag: [t.string, t.special(t.string), t.regexp, t.character], color: 'var(--json-str)' },
  { tag: [t.number, t.color, t.unit], color: 'var(--json-num)' },
  { tag: [t.propertyName, t.attributeName, t.tagName, t.definition(t.propertyName)], color: 'var(--json-key)' },
  { tag: [t.typeName, t.className, t.namespace, t.annotation, t.meta, t.macroName], color: 'var(--method-patch)' },
  { tag: [t.function(t.variableName), t.function(t.definition(t.variableName)), t.labelName], color: 'var(--hunk)' },
  { tag: [t.comment, t.quote, t.processingInstruction], color: 'var(--text-muted)' }, { tag: t.comment, fontStyle: 'italic' },
  { tag: t.null, color: 'var(--json-null)' },
  { tag: t.heading, fontWeight: 'bold', color: 'var(--hunk)' }, { tag: t.strong, fontWeight: 'bold' }, { tag: t.emphasis, fontStyle: 'italic' }, { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: [t.link, t.url], color: 'var(--accent)' }, { tag: t.monospace, color: 'var(--json-str)' },
  { tag: t.inserted, color: 'var(--success)' }, { tag: [t.deleted, t.invalid], color: 'var(--error)' },
]);
const PANEL = { backgroundColor: 'var(--panel-bg)', color: 'var(--text)' };
const looks = EditorView.theme({
  '&': { height: '100%', fontSize: '13px', color: 'var(--text)', backgroundColor: 'var(--bg)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'ui-monospace, Menlo, Consolas, monospace', lineHeight: '1.5' },
  '.cm-content': { caretColor: 'var(--text)' }, '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--text)' },
  '.cm-gutters': { backgroundColor: 'var(--bg)', color: 'var(--text-muted)', border: 'none' },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--hover-1)' }, '.cm-activeLineGutter': { color: 'var(--text)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: 'color-mix(in srgb, var(--accent) 30%, transparent)' },
  '.cm-selectionMatch': { backgroundColor: 'color-mix(in srgb, var(--accent) 16%, transparent)' },
  '.cm-searchMatch': { backgroundColor: 'color-mix(in srgb, var(--warning) 30%, transparent)' }, '.cm-searchMatch-selected': { backgroundColor: 'color-mix(in srgb, var(--warning) 60%, transparent)' },
  '&.cm-focused .cm-matchingBracket': { backgroundColor: 'var(--hover-3)', outline: '1px solid var(--border)' },
  '.cm-foldPlaceholder': { backgroundColor: 'var(--hover-2)', border: '1px solid var(--border)', color: 'var(--text-muted)' },
  '.cm-panels': PANEL, '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--border)' },
  '.cm-panel.cm-search': { padding: '6px 28px 6px 8px' }, '.cm-panel label': { display: 'inline-flex', alignItems: 'center', gap: '3px' },
  '.cm-textfield': { backgroundColor: 'var(--input-bg)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)' },
  '.cm-button': { backgroundImage: 'none', backgroundColor: 'var(--hover-2)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)' },
  '.cm-panel.cm-search [name=close]': { color: 'var(--text)', fontSize: '16px' },
  '.cm-tooltip': { ...PANEL, border: '1px solid var(--border)', borderRadius: 'var(--r)' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--active-bg)', color: 'var(--text)' },
});

const wrapping = new Compartment(), language = new Compartment(), look = new Compartment();
// Where the caret starts in the live view: below the properties. Counted as the editor does, with one character per line end.
const startOf = (text) => { const plain = text.slice(0, 40000).replace(/\r\n/g, '\n'); return Math.min(propertiesEnd(plain), plain.length); };
const PROSE = new Set(['Markdown', 'Plain text']);

// on: { change(view), place(view), md: for a Markdown file, mdlive.js's hooks and names() + file() for [[ ]], queries: for a Java file, querymarks.js's hooks, suggest(text, pos): what to offer there, as in jsonat.js, in place of the file's own words }. live: show it as it will look. eol: 'mixed' keeps each line's own end, as a character in the line.
export function makeEditor({ path, text, eol, readOnly, wrap, live, on }) {
  const names = on.md && [{ autocomplete: linkNames(on.md) }]; // one and the same each time it's asked for
  const suggested = on.suggest && [{ autocomplete: suggestedBy(on.suggest) }];
  const view = new EditorView({
    state: EditorState.create({
      doc: text, ...(live && { selection: { anchor: startOf(text) } }),
      extensions: [
        eol === 'mixed' ? EditorState.lineSeparator.of('\n') : [],
        lineNumbers(), highlightActiveLineGutter(), highlightSpecialChars(), history(), foldGutter(), drawSelection(), dropCursor(),
        EditorState.allowMultipleSelections.of(true), EditorState.tabSize.of(4), indentUnit.of(indentOf(text)), indentOnInput(),
        syntaxHighlighting(colours), looks, bracketMatching(), closeBrackets(), rectangularSelection(), crosshairCursor(), highlightActiveLine(), highlightSelectionMatches(),
        search({ top: true }), autocompletion(),
        PROSE.has(languageName(path)) || on.suggest ? [] : EditorState.languageData.of(() => [{ autocomplete: completeAnyWord }]),
        // The menus' keys come before CodeMirror's own.
        Prec.highest(EditorView.domEventHandlers({ keydown: (e) => on.key?.(e, true) && (e.stopPropagation(), true) })),
        keymap.of([...closeBracketsKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, ...defaultKeymap, indentWithTab]),
        readOnly ? [EditorState.readOnly.of(true)] : [],
        EditorView.contentAttributes.of({ 'aria-label': baseName(path), spellcheck: 'false' }),
        wrapping.of(wrap ? EditorView.lineWrapping : []), language.of([]), look.of(live ? liveView(on.md) : []),
        on.md ? EditorState.languageData.of(() => names) : [],
        on.suggest ? EditorState.languageData.of(() => suggested) : [],
        on.queries && /\.java$/i.test(path) ? queryMarks(on.queries) : [],
        EditorView.updateListener.of((u) => { if (u.docChanged) on.change(u.view); if (u.docChanged || u.selectionSet) on.place(u.view); }),
      ],
    }),
  });
  setLanguage(view, path);
  return view;
}
export async function setLanguage(view, path) {
  const found = languageOf(path), support = found ? await found[2](path).catch(() => []) : [];
  view.dispatch({ effects: language.reconfigure(support) });
}
export const setWrap = (view, on) => view.dispatch({ effects: wrapping.reconfigure(on ? EditorView.lineWrapping : []) });
export const setLive = (view, md) => { const end = md ? startOf(view.state.doc.toString()) : 0; view.dispatch({ effects: look.reconfigure(md ? liveView(md) : []), ...(view.state.selection.main.head < end && { selection: { anchor: end } }) }); };
// After [[: the project's Markdown files, and its images after ![[
const linkNames = (md) => async (cx) => {
  const m = cx.matchBefore(/!?\[\[[^[\]|#\n]*$/); if (!m) return null;
  const names = await md.names(), pictures = m.text[0] === '!', from = m.from + m.text.indexOf('[[') + 2;
  return { from, validFor: /^[^[\]|#\n]*$/, options: names.filter((n) => (isImage(n) ? pictures : isMarkdown(n) && n !== md.file())).map((n) => ({ label: wikiName(names, md.file(), n), detail: n.includes('/') ? n : '', type: 'text', boost: isMarkdown(n) ? 1 : 0,
    apply(view, c, a, b) { const shut = view.state.sliceDoc(b, b + 2) === ']]'; view.dispatch({ changes: { from: a, to: b, insert: c.label + (shut ? '' : ']]') }, selection: { anchor: a + c.label.length + 2 }, userEvent: 'input.complete' }); } })) };
};
// What is offered replaces what is there at that moment, with its quotes.
const suggestedBy = (ask) => (cx) => {
  const r = ask(cx.state.doc.toString(), cx.pos); if (!r) return null;
  const from = cx.state.sliceDoc(r.from, r.from + 1) === '"' && r.from < cx.pos ? r.from + 1 : r.from; if (from === cx.pos && !cx.explicit && from === r.from) return null;
  const apply = (o) => (view, _c, _from, pos) => { const at = ask(view.state.doc.toString(), pos) || { from: pos, to: pos }; view.dispatch({ changes: { from: at.from, to: at.to, insert: o.insert }, selection: { anchor: at.from + o.insert.length }, userEvent: 'input.complete' }); };
  return { from, validFor: /^[^"\n]*$/, options: r.options.map((o) => ({ label: o.label, detail: short(o.detail), type: 'property', apply: apply(o) })) };
};
const short = (text) => { const one = text.split(/(?<=\.)\s/)[0].replace(/\.$/, ''); return one.length > 90 ? `${one.slice(0, 88)}…` : one; };
// Colours the code blocks of a rendered page.
export async function colourCode(root) {
  await Promise.all([...root.querySelectorAll('code[data-lang]')].map(async (el) => {
    const d = byName(el.dataset.lang); if (!d) return;
    const support = await d.load().catch(() => null), text = el.textContent; if (!support || text.length > 100000) return;
    const out = []; let at = 0;
    highlightTree(support.language.parser.parse(text), colours, (from, to, cls) => { const s = document.createElement('span'); s.className = cls; s.textContent = text.slice(from, to); out.push(text.slice(at, from), s); at = to; });
    el.replaceChildren(...out, text.slice(at));
  }));
}
export { toggleTask, insertTable, redrawLive } from './mdlive.js';
export { renderMarkdown, renderCell } from './mdrender.js';
export const asText = (view, s) => view.state.toText(s);
// Undo stops at a save.
export const endStep = (view) => view.dispatch({ annotations: isolateHistory.of('full') });
export const textIn = (doc, eol) => doc.sliceString(0, doc.length, eol === '\r\n' ? '\r\n' : '\n');

// Brings a place to the top of the view, once the lines around it are measured.
export const showAt = (view, pos) => view.dispatch({ effects: EditorView.scrollIntoView(Math.min(pos, view.state.doc.length), { y: 'start', yMargin: 8 }) });

// Puts the caret on a line and column (both from 1) and selects `length` characters, in the middle of the view.
export function goTo(view, { line, col = 1, length = 0 }) {
  const l = view.state.doc.line(Math.min(Math.max(1, line), view.state.doc.lines)), from = Math.min(l.to, l.from + col - 1);
  view.dispatch({ selection: { anchor: from, head: Math.min(l.to, from + length) }, effects: EditorView.scrollIntoView(from, { y: 'center' }) });
}
export function placeOf(view) {
  const { main, ranges } = view.state.selection, l = view.state.doc.lineAt(main.head);
  const chosen = ranges.reduce((n, r) => n + r.to - r.from, 0);
  return `Ln ${l.number}, Col ${main.head - l.from + 1}${ranges.length > 1 ? ` (${ranges.length} carets)` : chosen ? ` (${chosen} selected)` : ''}`;
}
export { openSearchPanel as openSearch } from '@codemirror/search';

// ---- what the menus do in the editor (menus.js)
// One step out: the word, then what holds it. Shrinking takes the same steps back.
const steps = new WeakMap();
function expand(view) {
  const was = view.state.selection, word = was.main.empty && was.ranges.length === 1 && view.state.wordAt(was.main.head);
  if (word) view.dispatch({ selection: EditorSelection.single(word.from, word.to) }); else if (!selectParentSyntax(view)) return false;
  const s = steps.get(view);
  if (s?.now && s.now.eq(was) && s.doc === view.state.doc) s.before.push(was); else steps.set(view, { before: [was], doc: view.state.doc });
  steps.get(view).now = view.state.selection;
  return true;
}
function shrink(view) {
  const s = steps.get(view); if (!s?.before.length || s.doc !== view.state.doc || !s.now.eq(view.state.selection)) return false;
  s.now = s.before.pop(); view.dispatch({ selection: s.now, scrollIntoView: true });
  return true;
}
function duplicate(view) {
  if (view.state.selection.main.empty) return copyLineDown(view);
  view.dispatch(view.state.changeByRange((r) => { const text = view.state.doc.slice(r.from, r.to); return { changes: { from: r.to, insert: text }, range: EditorSelection.range(r.to, r.to + text.length) }; }), { scrollIntoView: true, userEvent: 'input.copyline' });
  return true;
}
function caretsAtLineEnds(view) {
  const { doc, selection } = view.state, ends = new Set();
  for (const r of selection.ranges) for (let n = doc.lineAt(r.from).number, last = doc.lineAt(r.to); n <= last.number; n++) if (n !== last.number || r.empty || r.to > last.from) ends.add(doc.line(n).to);
  view.dispatch({ selection: EditorSelection.create([...ends].sort((a, b) => a - b).map((p) => EditorSelection.cursor(p))) });
  return true;
}
function selectPrevious(view) {
  const { state } = view, { main, ranges } = state.selection;
  if (main.empty) { const w = state.wordAt(main.head); if (w) view.dispatch({ selection: EditorSelection.single(w.from, w.to) }); return !!w; }
  const text = state.sliceDoc(main.from, main.to), free = (m) => !ranges.some((r) => r.from < m.to && r.to > m.from);
  let hit = null; // the last one before the first selection, else the last in the file
  for (const [from, to] of [[0, ranges[0].from], [ranges[0].from, state.doc.length]]) {
    for (const m of new SearchCursor(state.doc, text, from, to)) if (free(m)) hit = m;
    if (hit) break;
  }
  if (!hit) return false;
  view.dispatch({ selection: state.selection.addRange(EditorSelection.range(hit.from, hit.to)), effects: EditorView.scrollIntoView(hit.from) });
  return true;
}
function openReplace(view) {
  openSearchPanel(view);
  const box = view.dom.querySelector('.cm-search [name=replace]'); if (box && view.dom.querySelector('.cm-search [name=search]')?.value) { box.focus(); box.select(); }
  return true;
}
export const COMMANDS = { undo, redo, selectAll, toggleLineComment, toggleBlockComment, moveLineUp, moveLineDown, copyLineUp, copyLineDown, addCursorAbove, addCursorBelow, cursorMatchingBracket, selectNextOccurrence, selectSelectionMatches,
  find: openSearchPanel, replace: openReplace, expand, shrink, duplicate, caretsAtLineEnds, selectPrevious };

// ---- what a file declares, for Go to Symbol
const DECLARES = { ClassDeclaration: 'class', InterfaceDeclaration: 'interface', EnumDeclaration: 'enum', RecordDeclaration: 'record', AnnotationTypeDeclaration: 'annotation', TypeAliasDeclaration: 'type', NamespaceDeclaration: 'namespace',
  MethodDeclaration: 'method', ConstructorDeclaration: 'constructor', FunctionDeclaration: 'function', ClassDefinition: 'class', FunctionDefinition: 'function', RuleSet: 'rule' };
const NAMED = /^(Definition|VariableDefinition|TypeDefinition|PropertyDefinition|PrivatePropertyDefinition|VariableName)$/;
// For languages without a tree: a word that declares, then a name.
const WORDS = /^\s*(?:(?:export|public|private|protected|internal|static|abstract|sealed|final|open|data|async|pub(?:\([^)]*\))?|default|override|suspend|inline|partial|virtual|unsafe)\s+)*(class|interface|struct|enum|trait|impl|func|fun|fn|function|def|module|object|message|service|type|namespace)\s+(?:\([^)]*\)\s*)?([\p{L}_$][\p{L}\p{N}_$.:-]*)/u;
export function symbolsIn(view) {
  const { state } = view, { doc } = state, out = [], tree = ensureSyntaxTree(state, doc.length, 400);
  const add = (name, kind, from, level) => { const l = doc.lineAt(from); out.push({ name, kind, line: l.number, col: from - l.from + 1, level }); };
  if (tree) {
    const around = []; // the declarations this one is inside of
    tree.iterate({ enter(n) {
      const head = /^(?:ATX|Setext)Heading(\d)$/.exec(n.name);
      if (head) { add(doc.lineAt(n.from).text.replace(/^#+\s*|\s*#*$/g, ''), `h${head[1]}`, n.from, +head[1] - 1); return false; }
      let kind = DECLARES[n.name]; if (!kind) return undefined;
      if (kind === 'rule') { const block = n.node.getChild('Block'); add(state.sliceDoc(n.from, block?.from ?? n.to).trim().replace(/\s+/g, ' ').slice(0, 120), kind, n.from, 0); return false; }
      while (around.length && around.at(-1).to <= n.from) around.pop();
      let c = n.node.firstChild; while (c && !NAMED.test(c.name)) c = c.nextSibling;
      if (!c) return undefined;
      if (kind === 'function' && around.at(-1)?.kind === 'class') kind = 'method';
      add(state.sliceDoc(c.from, c.to), kind, c.from, around.length); around.push({ to: n.to, kind });
      return undefined;
    } });
  }
  if (!out.length) for (let i = 1; i <= Math.min(doc.lines, 50000); i++) { const { text, from } = doc.line(i), m = text.length < 500 && WORDS.exec(text); if (m) add(m[2], m[1], from + text.indexOf(m[2], m[0].length - m[2].length), Math.min(3, Math.floor(/^\s*/.exec(text)[0].replace(/\t/g, '    ').length / 4))); }
  return out;
}
