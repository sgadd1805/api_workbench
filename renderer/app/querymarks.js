// "Run query" above each @Query of a Java file in the editor. main/springcode.js finds them in the text as it is now, also unsaved.
import { EditorView, Decoration, WidgetType, ViewPlugin } from '@codemirror/view';
import { StateField, StateEffect } from '@codemirror/state';

export const MARK = { read: 'Run query', update: 'Show rows it would change', insert: 'Show rows it would add', delete: 'Show rows it would delete' };

class Mark extends WidgetType {
  constructor(does, indent, below, run) { super(); Object.assign(this, { does, indent, below, run }); }
  eq(o) { return o.does === this.does && o.indent === this.indent && o.below === this.below; }
  toDOM(view) {
    const el = document.createElement('div'); el.className = 'cm-querymark'; el.style.paddingLeft = `calc(6px + ${this.indent}ch)`;
    const add = (text, show, title) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.title = title; el.append(b);
      b.addEventListener('mousedown', (e) => e.preventDefault()); // the caret stays where it is
      b.addEventListener('click', () => this.run(view, view.state.doc.lineAt(view.posAtDOM(el)).number + this.below, show));
    };
    if (MARK[this.does]) add(`▷ ${MARK[this.does]}`, '', this.does === 'read' ? 'Fill in its values and see the rows' : 'It is never run: you see the rows that it is about');
    if (this.does !== 'other') add('Show SQL', 'sql', 'What the database is sent');
    return el;
  }
  ignoreEvent() { return true; }
}

// find(text) → a promise of [{ line, top, does, problem }]; run(view, line, show)
export function queryMarks({ find, run }) {
  const set = StateEffect.define();
  const field = StateField.define({
    create: () => Decoration.none,
    update(old, tr) {
      for (const e of tr.effects) if (e.is(set)) return Decoration.set(e.value.filter((m) => m.line <= tr.state.doc.lines && m.does !== 'other' && !m.problem).map((m) => { const l = tr.state.doc.line(m.top); return Decoration.widget({ widget: new Mark(m.does, /^\s*/.exec(l.text)[0].replace(/\t/g, '    ').length, m.line - m.top, run), side: -1, block: true }).range(l.from); }), true);
      return tr.docChanged ? old.map(tr.changes) : old;
    },
    provide: (f) => EditorView.decorations.from(f),
  });
  const looker = ViewPlugin.fromClass(class {
    constructor(view) { this.view = view; this.look(0); }
    update(u) { if (u.docChanged) this.look(400); }
    look(ms) {
      clearTimeout(this.timer);
      this.timer = setTimeout(async () => {
        const { doc } = this.view.state, text = doc.toString(), had = this.view.state.field(field).size; if (!/@(?:[\w.]+\.)?(Query|NativeQuery)\b/.test(text)) { if (had) this.view.dispatch({ effects: set.of([]) }); return; }
        const marks = await find(text).catch(() => []);
        if (!this.gone && this.view.state.doc === doc && (marks.length || had)) this.view.dispatch({ effects: set.of(marks) });
      }, ms);
    }
    destroy() { this.gone = true; clearTimeout(this.timer); }
  });
  return [field, looker];
}
