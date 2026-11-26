import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withPage } from './harness.mjs';

test('withPage renders html and runs code in the page', async () => {
  const text = await withPage('<p id="x">hello</p>', (page) => page.textContent('#x'));
  assert.equal(text, 'hello');
});
