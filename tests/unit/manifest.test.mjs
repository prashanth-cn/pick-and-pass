import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const manifest = JSON.parse(readFileSync(new URL('../../extension/manifest.json', import.meta.url), 'utf8'));

test('L5: permissions are exactly activeTab, scripting, nativeMessaging, storage', () => {
  assert.deepEqual([...manifest.permissions].sort(), ['activeTab', 'nativeMessaging', 'scripting', 'storage']);
});

test('L5: no host_permissions and no content_scripts', () => {
  assert.equal('host_permissions' in manifest, false);
  assert.equal('content_scripts' in manifest, false);
  assert.equal('optional_host_permissions' in manifest, false);
});

test('L5: web_accessible_resources is only prompt.html for all URLs', () => {
  assert.deepEqual(manifest.web_accessible_resources, [{ resources: ['prompt.html'], matches: ['<all_urls>'] }]);
});

test('options_page is options.html and the file exists', () => {
  assert.equal(manifest.options_page, 'options.html');
  readFileSync(new URL('../../extension/options.html', import.meta.url));
});

test('store metadata: description is plain text <= 132 chars and sw.js DEFAULT_TITLE matches manifest', () => {
  assert.equal(typeof manifest.description, 'string');
  assert.ok(manifest.description.length > 0 && manifest.description.length <= 132);
  const sw = readFileSync(new URL('../../extension/sw.js', import.meta.url), 'utf8');
  assert.ok(sw.includes(`const DEFAULT_TITLE = '${manifest.action.default_title}';`));
});
