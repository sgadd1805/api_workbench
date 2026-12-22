// Local history's page: which file, its versions and the one shown (main/localhistory.js keeps them).
import { lineDiff, unifiedPatch } from '../shared/diff.js';
import { parsePatch } from './gitpatch.js';

export const versions = { path: '', list: null, at: 0, against: 'now', split: false, diff: null, error: '', recent: null, filter: '' };
export const HISTORY_DEFAULTS = { on: true, days: 30 };
export const WHY = { opened: 'As it was before', saved: 'Saved here', disk: 'Changed on disk', restored: 'Restored', deleted: 'Before it was deleted' };

export const patchOf = (a, b) => parsePatch(unifiedPatch(lineDiff(a, b, { words: false })));
// The version to show first: the newest, unless that is just what the file holds now.
export const firstShown = (list, nowIsNewest) => (nowIsNewest && list[1] ? list[1] : list[0])?.at || 0;
export const olderThan = (list, at) => list[list.findIndex((v) => v.at === at) + 1] || null;
export const recentShown = (s) => { const q = s.filter.trim().toLowerCase(); return (s.recent || []).filter((f) => !q || f.path.toLowerCase().includes(q)); };
