import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');
test('file listings, upload offsets, and downloads bypass offline cache and fetch timeouts', async () => {
  let handle;
  const calls = [];
  const response = { body: 'streamed directly' };
  vm.runInNewContext(source, {
    self: { location: { origin: 'https://homeos.example' }, addEventListener: (type, listener) => { if (type === 'fetch') handle = listener; } },
    URL,
    fetch: async (request, options) => { calls.push({ request, options }); return response; },
    caches: { open: () => { throw new Error('Large files must never enter the offline cache'); } }
  });
  for (const path of ['/api/files', '/api/files?parentId=folder', '/api/files/uploads/id', '/api/files/id/download']) {
    let result;
    const request = { url: `https://homeos.example${path}`, method: 'GET' };
    handle({ request, respondWith: value => { result = value; } });
    assert.equal(await result, response);
    assert.equal(calls.at(-1).request, request);
    assert.equal(calls.at(-1).options.cache, 'no-store');
  }
});
