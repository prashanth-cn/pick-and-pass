import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { available, send } from '../../bridge/targets/desktop.mjs';
import { sendTo } from '../../bridge/targets/index.mjs';

const bins = { osascript: '/usr/bin/osascript', open: '/usr/bin/open' };

function setup(results = []) {
  const calls = [];
  const run = async (file, args) => {
    calls.push({ file, args });
    return results[calls.length - 1] ?? { code: 0, stdout: 'ok', stderr: '' };
  };
  const dir = mkdtempSync(join(tmpdir(), 'p2c-desk-'));
  return { calls, dir, ctx: { run, config: { bins, desktopApp: tmpdir() } } };
}

test('desk-a: exact osascript and open argv; message.txt is 0600', async () => {
  const { ctx, calls, dir } = setup();
  const text = 'make it blue\x1b[201~ ok';
  const r = await sendTo(ctx, { kind: 'desktop' }, { text, dir });
  assert.equal(r.detail, 'Copied. Paste in Claude with Cmd+V');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].file, bins.osascript);
  assert.deepEqual(calls[0].args.slice(0, 2), ['-l', 'JavaScript']);
  assert.equal(calls[0].args[2], '-e');
  assert.match(calls[0].args[3], /^ObjC\.import\('AppKit'\);function run\(argv\)/);
  assert.ok(!calls[0].args[3].includes('make it blue'));
  assert.deepEqual(calls[0].args.slice(4), [`${dir}/message.txt`]);
  assert.deepEqual(calls[1], { file: bins.open, args: ['-b', 'com.anthropic.claudefordesktop'] });
  assert.equal(readFileSync(`${dir}/message.txt`, 'utf8'), text);
  assert.equal(statSync(`${dir}/message.txt`).mode & 0o777, 0o600);
});

test('desk-b: an osascript failure gives the exact text; open failure too', async () => {
  const long = 'x'.repeat(400);
  const a = setup([{ code: 1, stdout: '', stderr: ` ${long}\n` }]);
  await assert.rejects(send(a.ctx, {}, { text: 't', dir: a.dir }), {
    message: `Could not copy to the clipboard: ${'x'.repeat(300)}`,
  });
  assert.equal(a.calls.length, 1);
  const b = setup([
    { code: 0, stdout: '', stderr: '' },
    { code: 1, stdout: '', stderr: 'no' },
  ]);
  await assert.rejects(send(b.ctx, {}, { text: 't', dir: b.dir }), {
    message: 'Claude desktop did not open. Is it installed?',
  });
});

test('desk-c: available is false off darwin or without the app', () => {
  const ctx = { config: { desktopApp: tmpdir() } };
  assert.equal(available(ctx), process.platform === 'darwin');
  assert.equal(available({ config: { desktopApp: join(tmpdir(), 'no-such-app-p2c') } }), false);
  const was = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'linux' });
  try {
    assert.equal(available(ctx), false);
  } finally {
    Object.defineProperty(process, 'platform', was);
  }
});
