// YAML that stands for far more than it says (main/yaml.js), and API documents from an address (main/specs.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const yaml = require('../main/yaml.js'), { readSpec, parseText } = require('../main/specs.js'), { serviceOf } = require('../main/projectcommands.js'), { parseYaml } = require('../main/importfiles.js');

const repeated = (levels, first = 'a0: &a0 {x: 1}\n') => first + Array.from({ length: levels }, (_, i) => `a${i + 1}: &a${i + 1} {${[...'pqrstuvw'].map((k) => `${k}: *a${i}`).join(', ')}}\n`).join('');

test('aliases work, until they repeat too much', () => {
  assert.deepEqual(yaml.load('base: &b {n: 1}\nuse: *b\n'), { base: { n: 1 }, use: { n: 1 } });
  assert.deepEqual(yaml.loadAll('a: 1\n---\nb: 2\n'), [{ a: 1 }, { b: 2 }]);
  assert.equal(yaml.load(''), undefined);
  assert.throws(() => yaml.load(repeated(12)), /too many times/);
  assert.throws(() => yaml.load('a: &a [*a]\n'), /contains itself|unidentified alias/);
  assert.throws(() => parseYaml(repeated(12)), /too many times/);
  assert.throws(() => parseText(repeated(12, 'openapi: 3.0.0\na0: &a0 {x: 1}\n'), 'a.yaml'), /too many times/);
  assert.match(serviceOf(repeated(12), 'application.yml').why, /too many times/);
});

test('an API document from an address: read as before, refused over 20 MB once unpacked', async () => {
  const spec = { openapi: '3.0.0', info: { title: 'Pets é', version: '1' }, paths: { '/pets': { get: {} } } }, big = zlib.gzipSync(Buffer.alloc(30 * 1024 * 1024, 32));
  const server = http.createServer((req, res) => { if (req.url === '/big.json') { res.setHeader('content-encoding', 'gzip'); return res.end(big); } if (req.url === '/no.json') { res.statusCode = 404; return res.end(); } return res.end(`\uFEFF${JSON.stringify(spec)}`); });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const at = `http://127.0.0.1:${server.address().port}`;
  try {
    const got = await readSpec(`${at}/pets.json`); assert.deepEqual([got.title, got.operationCount], ['Pets é', 1]);
    await assert.rejects(readSpec(`${at}/big.json`), /larger than 20 MB/);
    await assert.rejects(readSpec(`${at}/no.json`), /HTTP 404/);
  } finally { server.closeAllConnections(); server.close(); }
});
