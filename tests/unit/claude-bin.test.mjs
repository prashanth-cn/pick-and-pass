import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { binUsable, claudeUsable } from '../../bridge/claude-bin.mjs';

test('claudeUsable: an executable file is usable; a directory, a missing path and a bare name are not', () => {
  const dir = mkdtempSync(join(tmpdir(), 'p2c-claude-'));
  const file = join(dir, 'claude');
  writeFileSync(file, '#!/bin/sh\nexit 0\n');
  chmodSync(file, 0o755);
  const sub = join(dir, 'claude-dir');
  mkdirSync(sub);
  assert.equal(claudeUsable(file), true);
  assert.equal(claudeUsable(sub), false, 'a directory has X_OK but cannot be run');
  assert.equal(claudeUsable(join(dir, 'missing')), false);
  assert.equal(claudeUsable('claude'), false);
  assert.equal(claudeUsable(undefined), false);
});

test('td-n: binUsable on win32 accepts an existing file and refuses a relative path and a folder', () => {
  const dir = mkdtempSync(join(tmpdir(), 'p2c-winbin-'));
  const file = join(dir, 'wt.exe');
  writeFileSync(file, '');
  const sub = join(dir, 'dir');
  mkdirSync(sub);
  assert.equal(binUsable(file, 'win32'), true);
  assert.equal(binUsable(sub, 'win32'), false);
  assert.equal(binUsable('wt.exe', 'win32'), false);
  assert.equal(binUsable(join(dir, 'missing.exe'), 'win32'), false);
});
