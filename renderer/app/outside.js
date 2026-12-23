// The VS Code extension can share the app's data. When it saves, its changes are merged into this window's data
// (store.js syncDB, main/storage.js) and shown here, keeping what is being edited, sent or typed.
import { notify } from '../shared/notify.js';
import { DB, onOutsideChange, syncDB } from './store.js';
import { outsideChange } from './edits.js';
import { keepingPlace } from './views/keep.js';
import { renderAll } from './views/index.js';
import { applyAppearance, applyAiSetting } from './actions/index.js';
import { pushNotes } from './actions/notes.js';

export function initOutside() {
  onOutsideChange((take) => {
    const conflicts = outsideChange(take);
    applyAppearance(); applyAiSetting(); pushNotes();
    keepingPlace(document.body, renderAll);
    if (!conflicts.length) return;
    const names = conflicts.filter(Boolean).map((n) => `“${n}”`);
    const what = names.slice(0, 3).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '');
    notify(`${what || 'A setting'} was changed here and outside the app at the same moment: this window's version was kept`, 'error', 12000);
  });
  window.electronAPI.onStorageChanged(syncDB);
}
