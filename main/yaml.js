'use strict';
// YAML text from files and addresses. An alias (*name) repeats a part of the text, so a few hundred bytes can stand for billions of
// values: text that stands for more than MAX_VALUES is refused, before anything goes through its values.
const yaml = require('js-yaml');

const MAX_VALUES = 2_000_000;

function checkSize(root) {
  const sizes = new Map(), open = new Set(); // object → how many values it stands for
  const sizeOf = (x) => {
    if (!x || typeof x !== 'object') return 1;
    if (sizes.has(x)) return sizes.get(x);
    if (open.has(x)) throw new Error('The YAML has a part that contains itself');
    open.add(x);
    let n = 1; for (const k of Object.keys(x)) n += sizeOf(x[k]);
    open.delete(x); sizes.set(x, n);
    if (n > MAX_VALUES) throw new Error('The YAML repeats its parts too many times to be read');
    return n;
  };
  sizeOf(root);
  return root;
}

const load = (text, options) => checkSize(yaml.load(text, options));
const loadAll = (text, options) => yaml.loadAll(text, null, options).map(checkSize);

module.exports = { ...yaml, load, loadAll };
