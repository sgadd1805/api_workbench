// The full path of a request: under its name in the sidebar, and under the URL field with variables filled in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shownUrl, copiedUrl, urlPath } from '../renderer/app/vars.js';

test('urlPath: the path without host, variable host or query', () => {
  for (const [url, path] of [
    ['https://api.example.com/v1/orders/42?x=/no#y', '/v1/orders/42'],
    ['{{baseUrl}}/batch/jobs/{{jobId}}/status', '/batch/jobs/{{jobId}}/status'],
    ['http://{{host}}:8080/a', '/a'],
    ['{{ base Url }}{{ctx}}/a/b', '/a/b'],
    ['/only/path', '/only/path'],
    ['localhost:8080/a', '/a'],
    ['wss://h/socket', '/socket'],
    ['https://h', ''], ['https://h/', ''], ['https://h?next=/x', ''], ['localhost:50051', ''], ['{{baseUrl}}', ''], ['', ''], [undefined, ''],
  ]) assert.equal(urlPath(url), path, String(url));
});

test('shownUrl: fills in variables, hides secrets, leaves unknown and dynamic ones', () => {
  const vars = { baseUrl: { value: 'https://h/api' }, key: { value: 's3cret', secret: true } };
  assert.equal(shownUrl('{{baseUrl}}/x/{{id}}?k={{key}}&u={{$uuid}}', vars), 'https://h/api/x/{{id}}?k=••••••&u={{$uuid}}');
  assert.equal(copiedUrl('{{baseUrl}}/x?k={{key}}', vars), 'https://h/api/x?k={{key}}', 'a copy keeps the name of a secret');
  assert.equal(shownUrl('{{toString}}', vars), '{{toString}}');
});
