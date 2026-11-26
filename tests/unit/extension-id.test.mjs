import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { extensionId } from '../../bridge/extension-id.mjs';

const manifest = JSON.parse(readFileSync(new URL('../../extension/manifest.json', import.meta.url), 'utf8'));

test('extensionId is 32 chars in a-p', () => {
  assert.match(extensionId(manifest.key), /^[a-p]{32}$/);
});

test('extensionId is deterministic and depends on the key', () => {
  assert.equal(extensionId(manifest.key), extensionId(manifest.key));
  assert.notEqual(extensionId(manifest.key), extensionId(Buffer.from('other').toString('base64')));
});
