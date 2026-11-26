import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

// Owner rule: every commit and merge the flow scripts make is signed.
test('every git merge/commit in scripts/ is signed with -S', () => {
  const dir = join(import.meta.dirname, '..', '..', 'scripts');
  const bad = [];
  for (const name of readdirSync(dir).filter((f) => f.endsWith('.sh'))) {
    readFileSync(join(dir, name), 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (/^\s*#/.test(line)) return;
        if (/\bgit (-C \S+ )?(merge|commit)\b(?! --abort)(?!-base)/.test(line) && !/\s-S\b/.test(line))
          bad.push(`${name}:${i + 1}`);
      });
  }
  assert.deepEqual(bad, []);
});
