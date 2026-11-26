import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hostManifest, hostScript } from '../../bridge/install.mjs';

test('the host manifest names the host, the script and only the extension origin', () => {
  assert.deepEqual(hostManifest({ repo: '/r', id: 'abc' }), {
    name: 'com.pick_to_claude.bridge',
    description: 'pick-to-claude bridge',
    path: '/r/bridge/host.sh',
    type: 'stdio',
    allowed_origins: ['chrome-extension://abc/'],
  });
});

test('host.sh runs host.mjs with the absolute node and passes the arguments on', () => {
  assert.equal(hostScript('/n/node', '/r'), '#!/bin/sh\nexec "/n/node" "/r/bridge/host.mjs" "$@"\n');
});
