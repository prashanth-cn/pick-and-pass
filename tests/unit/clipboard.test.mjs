import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { send } from '../../bridge/targets/clipboard.mjs';
import { sendTo } from '../../bridge/targets/index.mjs';

test('clip-a: darwin clipboard copies via osascript with 0600 message.txt and deletes it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p2c-clip-'));
  let seenText;
  let seenMode;
  const calls = [];
  const ctx = {
    platform: 'darwin',
    config: { bins: { osascript: '/usr/bin/osascript' } },
    run: async (file, args) => {
      calls.push({ file, args });
      seenText = readFileSync(args[4], 'utf8');
      seenMode = statSync(args[4]).mode & 0o777;
      return { code: 0, stdout: 'ok', stderr: '' };
    },
  };
  const r = await sendTo(ctx, { kind: 'clipboard' }, { text: 'hello\x1b[201~', dir });
  assert.equal(r.detail, 'Copied to clipboard.');
  assert.equal(calls[0].file, '/usr/bin/osascript');
  assert.equal(seenText, 'hello\x1b[201~');
  assert.equal(seenMode, 0o600);
  assert.equal(existsSync(join(dir, 'message.txt')), false);
});

test('clip-b: linux falls back from wl-copy to xclip; win32 runs PowerShell Set-Clipboard', async () => {
  const enoent = Object.assign(new Error('missing'), { code: 'ENOENT' });
  const linCalls = [];
  const r1 = await send(
    {
      platform: 'linux',
      config: { bins: {} },
      run: async (file, args, opts) => {
        linCalls.push({ file, args, input: opts?.input });
        if (file === 'wl-copy') throw enoent;
        return { code: 0, stdout: '', stderr: '' };
      },
    },
    { kind: 'clipboard' },
    { text: 'hi', dir: tmpdir() },
  );
  assert.equal(r1.detail, 'Copied to clipboard.');
  assert.deepEqual(
    linCalls.map((c) => c.file),
    ['wl-copy', 'xclip'],
  );
  assert.equal(linCalls[1].input, 'hi');

  const dir = mkdtempSync(join(tmpdir(), 'p2c-clipw-'));
  const winCalls = [];
  const r2 = await sendTo(
    {
      platform: 'win32',
      config: { bins: {} },
      run: async (file, args) => {
        winCalls.push({ file, args });
        return { code: 0, stdout: '', stderr: '' };
      },
    },
    { kind: 'clipboard' },
    { text: 'win hi', dir },
  );
  assert.equal(r2.detail, 'Copied to clipboard.');
  assert.equal(winCalls[0].file, 'powershell.exe');
  assert.equal(existsSync(join(dir, 'message.txt')), false);
});
