import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allowedWordsUrl, loadAllowedWords } from './allowedWords.js';

test('allowed words load directly from pvme-guides without a cached snapshot', async () => {
  const source = 'adren\nnewpvmeterm\n';
  assert.equal(await loadAllowedWords(async (url, options) => {
    assert.equal(url, allowedWordsUrl);
    assert.equal(options.cache, 'no-store');
    assert.ok(options.signal instanceof AbortSignal);
    return new Response(source);
  }), source);
});

test('failed or invalid GitHub responses never fall back to a bundled list', async () => {
  for (const response of [new Response('Unavailable', { status: 503 }), new Response(''), new Response('<html>Error</html>')]) {
    await assert.rejects(loadAllowedWords(async () => response), /allowed-word list/);
  }
  await assert.rejects(loadAllowedWords(async () => { throw new Error('Offline'); }), /Offline/);
});
