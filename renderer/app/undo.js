// Deletes happen at once, with an Undo button on the toast instead of a "type DELETE" prompt.
// undoable() snapshots the projects, feature groups and open tabs, runs the change, and Undo puts
// the snapshot back (request ids are kept, so tabs, history and feature groups line up again), with what was changed
// since the delete, here or in VS Code.
import { notify } from '../shared/notify.js';
import { mergeDB } from '../shared/merge.js';
import { DB, S, saveDB, findReq } from './store.js';
import { renderAll } from './views/index.js';

export function undoable(message, change) {
  const snap = { projects: structuredClone(DB.projects), features: structuredClone(DB.features), tabs: S.tabs, reqId: S.req?.id, envId: S.envId };
  change();
  const after = structuredClone({ projects: DB.projects, features: DB.features });
  saveDB(); renderAll();
  notify(message, 'info', 8000, { label: 'Undo', run: () => {
    const { db } = mergeDB(after, { projects: snap.projects, features: snap.features }, { projects: DB.projects, features: DB.features });
    DB.projects = db.projects; DB.features = db.features;
    S.tabs = snap.tabs.filter((t) => findReq(t.id));
    S.req = (snap.reqId && findReq(snap.reqId)?.r) || null;
    S.envId = snap.envId;
    saveDB(); renderAll();
    notify('Restored');
  } });
}
