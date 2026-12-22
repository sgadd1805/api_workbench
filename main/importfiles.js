'use strict';
// Reading what an import needs that isn't one JSON file: YAML text, and the folder of a Bruno collection.
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const MAX_FILES = 20000, MAX_DEPTH = 20, MAX_FILE_BYTES = 20 * 1024 * 1024;
const SKIP = new Set(['node_modules', '.git']);
const MARKERS = ['opencollection.yml', 'opencollection.yaml', 'bruno.json'];

// Plain JSON types only: a date stays the text it was.
const parseYaml = (text) => yaml.load(String(text).replace(/^\uFEFF/, ''), { schema: yaml.JSON_SCHEMA, json: true });

// → { folder, files: [{ rel, text } | { rel, data } (YAML) | { rel, error }] }. .env files are left alone: they hold secrets.
function readBrunoFolder(folder) {
  if (!MARKERS.some((m) => fs.existsSync(path.join(folder, m)))) throw new Error("That folder isn't a Bruno collection: it has no bruno.json or opencollection.yml. Choose the folder of one collection");
  const files = [];
  (function walk(dir, depth) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, e.name), rel = path.relative(folder, full).split(path.sep).join('/');
      if (e.isDirectory()) {
        // A collection inside this one is one of its own.
        if (depth < MAX_DEPTH && !SKIP.has(e.name) && !MARKERS.some((m) => fs.existsSync(path.join(full, m)))) walk(full, depth + 1);
      } else if (e.isFile() && (/\.(bru|ya?ml|js)$/i.test(e.name) || rel === 'bruno.json')) {
        if (files.length >= MAX_FILES) throw new Error(`More than ${MAX_FILES} files in that folder`);
        try {
          if (fs.statSync(full).size > MAX_FILE_BYTES) throw new Error('larger than 20 MB');
          files.push(/\.js$/i.test(e.name) ? { rel } : /\.ya?ml$/i.test(e.name) ? { rel, data: parseYaml(fs.readFileSync(full, 'utf8')) ?? {} } : { rel, text: fs.readFileSync(full, 'utf8') });
        } catch (err) { files.push({ rel, error: err.message.split('\n')[0] }); }
      }
    }
  })(folder, 0);
  return { folder, files };
}

const guard = (fn) => { try { return { ok: true, ...fn() }; } catch (err) { return { ok: false, error: err.message.split('\n')[0] }; } };
function register(ipcMain) {
  ipcMain.handle('import-yaml', (_e, text) => guard(() => ({ data: parseYaml(text) })));
  ipcMain.handle('import-bruno-folder', (_e, folder) => guard(() => readBrunoFolder(String(folder || ''))));
}

module.exports = { register, parseYaml, readBrunoFolder };
