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

// review.sh text check: JS strings in all three quote styles reach the summary.
test('review.sh text-check finds \'…\', "…" and `…` strings in added lines', async () => {
  const { execFileSync } = await import('node:child_process');
  const src = readFileSync(join(import.meta.dirname, '..', '..', 'scripts', 'review.sh'), 'utf8');
  const m = src.match(/\| awk '\n([\s\S]*?)\n\s*}' \| awk/);
  assert.ok(m, 'text-check awk program not found in review.sh');
  const program = `${m[1]}\n}`;
  const diff = [
    'diff --git a/x.js b/x.js',
    '+++ b/x.js',
    '@@ -0,0 +1,4 @@',
    "+const a = 'Sent to the pane';",
    '+const b = `Queued in ${l}. It will run`;',
    '+const c = "double quoted text";',
    "+const d = 'ab';",
    '',
  ].join('\n');
  const out = execFileSync('awk', [program], { input: diff, encoding: 'utf8' });
  assert.deepEqual(out.trim().split('\n'), [
    "text-check: x.js:1: 'Sent to the pane'",
    'text-check: x.js:2: `Queued in ${l}. It will run`',
    'text-check: x.js:3: "double quoted text"',
  ]);
});
