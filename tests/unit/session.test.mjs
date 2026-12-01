import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promptArg, resolveCwd } from '../../bridge/session.mjs';

test('ses-a: resolveCwd expands ~, resolves a symlink, refuses a file with "Folder not found: <input>"', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'p2c-ses-')));
  const dir = join(root, 'proj');
  const link = join(root, 'link');
  const file = join(root, 'plain.txt');
  mkdirSync(dir);
  symlinkSync(dir, link);
  writeFileSync(file, 'hi');
  assert.deepEqual(await resolveCwd(link), { cwd: link, realCwd: dir });
  await assert.rejects(resolveCwd(file), { message: `Folder not found: ${file}` });
  await assert.rejects(resolveCwd(join(root, 'nope')), { message: `Folder not found: ${join(root, 'nope')}` });

  const base = `p2c-ses-home-${process.pid}`;
  const homeDir = join(homedir(), '.cache', base);
  mkdirSync(homeDir, { recursive: true });
  try {
    const r = await resolveCwd(`~/.cache/${base}`);
    assert.equal(r.cwd, homeDir);
    assert.equal(r.realCwd, realpathSync(homeDir));
  } finally {
    rmSync(homeDir, { recursive: true, force: true });
  }
});

test('ses-b: promptArg strips \\x1b[201~ and puts a space before a leading -', () => {
  assert.equal(promptArg('a\x1b[201~b'), 'a[201~b');
  assert.equal(promptArg('--dangerously-skip-permissions'), ' --dangerously-skip-permissions');
  assert.equal(promptArg('\x1b-flag'), ' -flag');
  assert.equal(promptArg('plain -x'), 'plain -x');
});
