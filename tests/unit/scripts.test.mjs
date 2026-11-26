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

// review.sh: a refused run must not leave the previous run's summary to be read as a new result.
test('review.sh removes the old summary even when it refuses', async () => {
  const { execFileSync, spawnSync } = await import('node:child_process');
  const { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const script = join(import.meta.dirname, '..', '..', 'scripts', 'review.sh');
  const dir = mkdtempSync(join(tmpdir(), 'review-stale-'));
  try {
    const git = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    git('config', 'commit.gpgsign', 'false');
    writeFileSync(join(dir, 'f'), 'x');
    git('add', 'f');
    git('commit', '-q', '-m', 'init');
    git('branch', 'feat/f');
    git('branch', 'release/f');
    const state = join(dir, '.git', 'flow-review', 'f');
    const summary = join(state, 'summary.txt');
    const verdicts = join(state, 'text-verdicts.txt');
    const seed = () => {
      mkdirSync(state, { recursive: true });
      writeFileSync(summary, 'overall: PASS\n');
      writeFileSync(verdicts, 'ok\n');
    };
    const run = (...a) => spawnSync('bash', [script, 'f', ...a], { cwd: dir, encoding: 'utf8' });

    seed();
    const dry = run('--dry-run');
    assert.match(dry.stderr, /use --reuse/);
    assert.ok(existsSync(summary), '--dry-run keeps the summary');
    assert.ok(existsSync(verdicts), '--dry-run keeps the verdicts');
    const st = spawnSync('bash', [script, '--status', 'f'], { cwd: dir, encoding: 'utf8' });
    assert.equal(st.status, 0);
    assert.match(st.stdout, /overall: PASS/);
    assert.ok(existsSync(summary), '--status keeps the summary');

    const r = run();
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /use --reuse/);
    assert.ok(!existsSync(summary), 'a refused run removes the old summary');
    assert.ok(!existsSync(verdicts), 'a refused run removes the old verdicts');
    const st2 = spawnSync('bash', [script, '--status', 'f'], { cwd: dir, encoding: 'utf8' });
    assert.notEqual(st2.status, 0);
    assert.match(st2.stderr, /no summary/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
