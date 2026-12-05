import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { available, send } from '../../bridge/targets/desktop.mjs';
import { sendTo } from '../../bridge/targets/index.mjs';

const bins = { osascript: '/usr/bin/osascript', open: '/usr/bin/open' };

function setup(results = [], onCall) {
  const calls = [];
  const run = async (file, args) => {
    calls.push({ file, args });
    onCall?.(file, args);
    return results[calls.length - 1] ?? { code: 0, stdout: 'ok', stderr: '' };
  };
  const dir = mkdtempSync(join(tmpdir(), 'p2c-desk-'));
  return { calls, dir, ctx: { platform: 'darwin', run, config: { bins, desktopApp: tmpdir() } } };
}

test('desk-a: exact osascript and open argv; message.txt is 0600 and deleted after send', async () => {
  let seenText;
  let seenMode;
  const { ctx, calls, dir } = setup([], (file, args) => {
    if (file === bins.osascript) {
      seenText = readFileSync(args[4], 'utf8');
      seenMode = statSync(args[4]).mode & 0o777;
    }
  });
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
  assert.equal(seenText, text);
  assert.equal(seenMode, 0o600);
  assert.equal(existsSync(`${dir}/message.txt`), false);
});

test('desk-b: an osascript failure gives the exact text; open failure too; message.txt is deleted either way', async () => {
  const long = 'x'.repeat(400);
  const a = setup([{ code: 1, stdout: '', stderr: ` ${long}\n` }]);
  await assert.rejects(send(a.ctx, {}, { text: 't', dir: a.dir }), {
    message: `Could not copy to the clipboard: ${'x'.repeat(300)}`,
  });
  assert.equal(a.calls.length, 1);
  assert.equal(existsSync(`${a.dir}/message.txt`), false);
  const b = setup([
    { code: 0, stdout: '', stderr: '' },
    { code: 1, stdout: '', stderr: 'no' },
  ]);
  await assert.rejects(send(b.ctx, {}, { text: 't', dir: b.dir }), {
    message: 'Claude desktop did not open. Is it installed?',
  });
  assert.equal(existsSync(`${b.dir}/message.txt`), false);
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

test('ext-b: mode link URL-encodes, strips control chars, cuts at 2000 without splitting a surrogate pair, and handles open failure', async () => {
  const a = setup();
  const r = await sendTo(a.ctx, { kind: 'desktop', mode: 'link' }, { text: 'a & b=1? #x\x1b[201~\ny', dir: a.dir });
  assert.equal(r.detail, 'Opened a new Claude desktop session with the prompt filled in. Press Enter there to send.');
  assert.deepEqual(a.calls, [
    { file: bins.open, args: [`claude://code/new?q=${encodeURIComponent('a & b=1? #x[201~\ny')}`] },
  ]);
  assert.equal(existsSync(`${a.dir}/message.txt`), false);

  const b = setup();
  await send(b.ctx, { kind: 'desktop', mode: 'link' }, { text: `${'z'.repeat(1999)}😀tail`, dir: b.dir });
  assert.equal(b.calls[0].args[0], `claude://code/new?q=${'z'.repeat(1999)}`);

  const c = setup();
  await send(c.ctx, { kind: 'desktop', mode: 'link' }, { text: 'q'.repeat(2500), dir: c.dir });
  assert.equal(c.calls[0].args[0], `claude://code/new?q=${'q'.repeat(2000)}`);

  const d = setup([{ code: 1, stdout: '', stderr: 'no' }]);
  await assert.rejects(send(d.ctx, { kind: 'desktop', mode: 'link' }, { text: 't', dir: d.dir }), {
    message: 'Claude desktop did not open. Is it installed?',
  });
});
