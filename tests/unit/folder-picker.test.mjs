import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pickFolder } from '../../bridge/folder-picker.mjs';
import { handle, logError } from '../../bridge/host.mjs';

test('fp-a: darwin pickFolder runs osascript chooseFolder and handles path, cancel, and error', async () => {
  const calls = [];
  const make = (res) => ({
    platform: 'darwin',
    config: { bins: { osascript: '/usr/bin/osascript' } },
    run: async (file, args, opts) => {
      calls.push({ file, args, opts });
      return res;
    },
  });
  assert.deepEqual(await pickFolder(make({ code: 0, stdout: '/Users/me/proj\n', stderr: '' })), {
    path: '/Users/me/proj',
  });
  assert.equal(calls[0].file, '/usr/bin/osascript');
  assert.deepEqual(calls[0].args.slice(0, 2), ['-l', 'JavaScript']);
  assert.match(calls[0].args[3], /chooseFolder/);
  assert.deepEqual(await pickFolder(make({ code: 0, stdout: '\n', stderr: '' })), { path: null });
  assert.deepEqual(await pickFolder(make({ code: 1, stdout: '', stderr: 'User canceled. (-128)' })), { path: null });
  await assert.rejects(pickFolder(make({ code: 1, stdout: '', stderr: 'boom' })), {
    message: 'Could not open the folder picker.',
  });
});

test('fp-b: linux pickFolder tries zenity then kdialog; missing both throws', async () => {
  const enoent = Object.assign(new Error('missing'), { code: 'ENOENT' });
  const seen = [];
  const r = await pickFolder({
    platform: 'linux',
    config: { bins: {} },
    run: async (file, args) => {
      seen.push([file, args]);
      if (file === 'zenity') throw enoent;
      return { code: 0, stdout: '/home/me/app\n', stderr: '' };
    },
  });
  assert.deepEqual(r, { path: '/home/me/app' });
  assert.deepEqual(
    seen.map((s) => s[0]),
    ['zenity', 'kdialog'],
  );
  assert.deepEqual(
    await pickFolder({
      platform: 'linux',
      config: { bins: {} },
      run: async () => ({ code: 1, stdout: '', stderr: '' }),
    }),
    { path: null },
  );
  await assert.rejects(
    pickFolder({
      platform: 'linux',
      config: { bins: {} },
      run: async () => {
        throw enoent;
      },
    }),
    /No folder picker found/,
  );
});

test('fp-c: win32 pickFolder runs PowerShell FolderBrowserDialog and host dispatches pick-folder', async () => {
  const r = await pickFolder({
    platform: 'win32',
    config: { bins: {} },
    run: async (file, args) => {
      assert.equal(file, 'powershell.exe');
      assert.ok(args.includes('-STA'));
      return { code: 0, stdout: 'C:\\Users\\me\\proj\r\n', stderr: '' };
    },
  });
  assert.deepEqual(r, { path: 'C:\\Users\\me\\proj' });
  const home = mkdtempSync(join(tmpdir(), 'p2c-fp-'));
  const logged = [];
  const reply = await handle(
    { op: 'pick-folder' },
    {
      platform: 'darwin',
      config: { home, retentionDays: 7, bins: { osascript: '/usr/bin/osascript' } },
      run: async () => ({ code: 0, stdout: '/Users/me/work\n', stderr: '' }),
      log: (_h, entry) => logged.push(entry),
      now: () => new Date(),
    },
  );
  assert.deepEqual(reply, { ok: true, path: '/Users/me/work' });
  assert.equal(logged[0].op, 'pick-folder');
  assert.equal(logged[0].ok, true);
  assert.equal(logError('pick-folder', 'Could not open the folder picker.'), 'folder picker failed');
});
