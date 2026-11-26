import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launchWithExtension } from './harness.mjs';

test('the service worker runs under the ID derived from manifest.key', async () => {
  const h = await launchWithExtension();
  try {
    assert.equal(new URL(h.sw.url()).host, h.extensionId);
  } finally {
    await h.close();
  }
});
