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
        if (/\bgit (-C \S+ )?(merge|commit)\b(?! --abort)(?!-base)(?!-tree)/.test(line) && !/\s-S\b/.test(line))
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

// review.sh: a run that finds a live lock is refused before it touches the summary.
test('review-lock-a: a run while another holds the lock keeps the summary', async () => {
  const { execFileSync, spawnSync } = await import('node:child_process');
  const { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const script = join(import.meta.dirname, '..', '..', 'scripts', 'review.sh');
  const dir = mkdtempSync(join(tmpdir(), 'review-lock-'));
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
    const lock = join(state, 'lock');
    mkdirSync(state, { recursive: true });
    writeFileSync(summary, 'overall: PASS\n');
    writeFileSync(lock, String(process.pid));
    const run = () => spawnSync('bash', [script, 'f'], { cwd: dir, encoding: 'utf8' });

    const r = run();
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /another review of f is running/);
    assert.ok(existsSync(summary), 'a run refused for the lock keeps the summary');

    rmSync(lock);
    const r2 = run();
    assert.notEqual(r2.status, 0);
    assert.ok(!existsSync(summary), 'a run that got the lock removes the old summary');
    assert.ok(!existsSync(lock), 'no lock file is left');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// land.sh: main may move by tasks/-only commits after the review; anything else needs a re-review.
test('land.sh accepts a tasks/-only move of main and refuses the rest', async () => {
  const { execFileSync, spawnSync } = await import('node:child_process');
  const { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, chmodSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const script = join(import.meta.dirname, '..', '..', 'scripts', 'land.sh');
  const root = mkdtempSync(join(tmpdir(), 'land-tasks-'));
  try {
    // A `git` shim that drops -S, so the merge needs no signing key.
    const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    const bin = join(root, 'bin');
    mkdirSync(bin);
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/bash\nargs=()\nfor a in "$@"; do [ "$a" = -S ] || args+=("$a"); done\nexec ${realGit} "\${args[@]}"\n`,
    );
    chmodSync(join(bin, 'git'), 0o755);
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };

    // A repo with release/f ahead of main (changes a.txt and tasks/todo.md); returns helpers.
    const setup = (name) => {
      const dir = join(root, name);
      mkdirSync(dir);
      const git = (...a) => execFileSync(realGit, ['-C', dir, ...a], { encoding: 'utf8' });
      const commit = (file, text, msg) => {
        mkdirSync(join(dir, file, '..'), { recursive: true });
        writeFileSync(join(dir, file), text);
        git('add', file);
        git('commit', '-q', '-m', msg);
      };
      git('init', '-q', '-b', 'main');
      git('config', 'user.email', 't@example.com');
      git('config', 'user.name', 't');
      git('config', 'commit.gpgsign', 'false');
      commit('a.txt', 'a\n', 'init');
      commit('tasks/todo.md', 'one\n', 'todo');
      const main_sha = git('rev-parse', 'main').trim();
      git('switch', '-q', '-c', 'release/f');
      commit('b.txt', 'b\n', 'feature');
      commit('tasks/todo.md', 'release\n', 'release todo');
      const release_sha = git('rev-parse', 'HEAD').trim();
      git('switch', '-q', 'main');
      const state = join(dir, '.git', 'flow-review', 'f');
      mkdirSync(state, { recursive: true });
      writeFileSync(
        join(state, 'summary.txt'),
        `overall: PASS\nrelease_sha: ${release_sha}\nmain_sha: ${main_sha}\nfull_clean: no\n`,
      );
      const land = () => spawnSync('bash', [script, 'f'], { cwd: dir, encoding: 'utf8', env });
      return { dir, git, commit, land };
    };

    // (a) a tasks/-only commit on another file: land proceeds with a merge commit.
    const a = setup('a');
    a.commit('tasks/notes.md', 'n\n', 'bookkeeping');
    const ra = a.land();
    assert.equal(ra.status, 0, ra.stderr + ra.stdout);
    assert.match(
      ra.stdout,
      /^land: main moved by tasks\/ bookkeeping only \(1 commits\); landing without a re-review$/m,
    );
    assert.match(ra.stdout, /LANDED feature=f/);
    assert.match(a.git('log', '-1', '--format=%s', 'main').trim(), /^Merge branch 'release\/f'$/);
    assert.equal(a.git('rev-list', '--parents', '-n1', 'main').trim().split(' ').length, 3);

    // (b) a commit that touches a file outside tasks/: the old refusal.
    const b = setup('b');
    b.commit('tasks/notes.md', 'n\n', 'bookkeeping');
    b.commit('c.txt', 'c\n', 'code');
    const rb = b.land();
    assert.notEqual(rb.status, 0);
    assert.match(rb.stderr, /land: main moved since the review .*Run just review f --reuse/);
    assert.doesNotMatch(rb.stdout, /LANDED/);

    // (c) a tasks/-only commit that conflicts with the release: refused, repo left clean.
    const c = setup('c');
    c.commit('tasks/todo.md', 'main\n', 'todo on main');
    const rc = c.land();
    assert.notEqual(rc.status, 0);
    assert.match(rc.stderr, /land: release\/f no longer merges cleanly into main; run just review f --reuse/);
    assert.doesNotMatch(rc.stdout, /LANDED/);
    assert.ok(!existsSync(join(c.dir, '.git', 'MERGE_HEAD')), 'no merge in progress');
    assert.equal(c.git('status', '--porcelain').trim(), '');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// secrets-scan.sh: a planted key in the tree or only in history exits 1; a clean repo exits 0.
test('sec-a: a temp repo with a planted key exits 1; a clean one exits 0', async () => {
  const { execFileSync, spawnSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const script = join(import.meta.dirname, '..', '..', 'scripts', 'secrets-scan.sh');
  const repo = (prefix) => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    const g = (...a) => execFileSync('git', ['-C', d, ...a], { encoding: 'utf8' });
    g('init', '-q', '-b', 'main');
    g('config', 'user.email', 't@example.com');
    g('config', 'user.name', 't');
    g('config', 'commit.gpgsign', 'false');
    const commit = (msg) => {
      g('add', '-A');
      g('commit', '-q', '-m', msg);
    };
    return { d, commit };
  };
  const scan = (cwd) => spawnSync('bash', [script], { cwd, encoding: 'utf8' });
  const { d: dir, commit } = repo('secrets-scan-');
  try {
    writeFileSync(join(dir, 'a.txt'), 'nothing here\n');
    commit('init');
    const clean = scan(dir);
    assert.equal(clean.status, 0, clean.stderr);
    assert.equal(clean.stdout, 'secrets-scan: clean\n');

    // Built at runtime, so this file never holds a string the scan matches.
    const key = `${['sk', 'ant', 'api03'].join('-')}-${'A1b2C3d4E5f6G7h8I9j0'}`;
    writeFileSync(join(dir, 'a.txt'), `token=${key}\n`);
    commit('plant');
    const hit = scan(dir);
    assert.equal(hit.status, 1);
    assert.match(hit.stdout, /a\.txt:1:/);
    assert.ok(!hit.stdout.includes('secrets-scan: clean'));

    // Removed from the tree, still in history: still a hit.
    writeFileSync(join(dir, 'a.txt'), 'gone\n');
    commit('remove');
    const hist = scan(dir);
    assert.equal(hist.status, 1);
    assert.match(hist.stdout, /hits in history/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // Not a repo: exit 2. A repo whose history git cannot read (a missing object): exit 2, never "clean".
  const plain = mkdtempSync(join(tmpdir(), 'secrets-scan-plain-'));
  const broken = repo('secrets-scan-broken-');
  try {
    const none = scan(plain);
    assert.equal(none.status, 2);
    assert.ok(!none.stdout.includes('clean'));
    writeFileSync(join(broken.d, 'a.txt'), `first ${Math.random()}\n`);
    broken.commit('one');
    writeFileSync(join(broken.d, 'a.txt'), 'second\n');
    broken.commit('two');
    const { readdirSync, unlinkSync } = await import('node:fs');
    const firstBlob = execFileSync('git', ['-C', broken.d, 'rev-parse', 'HEAD~1:a.txt'], { encoding: 'utf8' }).trim();
    const objects = join(broken.d, '.git', 'objects');
    assert.ok(readdirSync(join(objects, firstBlob.slice(0, 2))).includes(firstBlob.slice(2)), 'a loose blob');
    unlinkSync(join(objects, firstBlob.slice(0, 2), firstBlob.slice(2)));
    const r = scan(broken.d);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /git log failed/);
    assert.ok(!r.stdout.includes('secrets-scan: clean'));
  } finally {
    rmSync(plain, { recursive: true, force: true });
    rmSync(broken.d, { recursive: true, force: true });
  }
  // Each other pattern, in the tree of its own repo.
  const others = [
    `-----BEGIN ${'RSA '}PRIVATE KEY-----`,
    `gh${'p'}_${'a'.repeat(36)}`,
    `AK${'IA'}${'A'.repeat(16)}`,
    `xo${'xb'}-${'1'.repeat(12)}`,
    `AI${'za'}${'B'.repeat(35)}`,
  ];
  for (const [i, text] of others.entries()) {
    const r = repo('secrets-scan-');
    try {
      writeFileSync(join(r.d, 'f.txt'), `${text}\n`);
      r.commit('x');
      assert.equal(scan(r.d).status, 1, `pattern ${i}`);
    } finally {
      rmSync(r.d, { recursive: true, force: true });
    }
  }
});

// secrets-scan.sh prints where a hit is, never what matched (the output goes to logs and to the review).
test('sec-b: hits are printed as file and line, never the matched text', async () => {
  const { execFileSync, spawnSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const script = join(import.meta.dirname, '..', '..', 'scripts', 'secrets-scan.sh');
  const dir = mkdtempSync(join(tmpdir(), 'secrets-scan-b-'));
  try {
    const g = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
    g('init', '-q', '-b', 'main');
    g('config', 'user.email', 't@example.com');
    g('config', 'user.name', 't');
    g('config', 'commit.gpgsign', 'false');
    // Built at runtime, so this file never holds a string the scan matches.
    const key = `${['sk', 'ant', 'api03'].join('-')}-${'A1b2C3d4E5f6G7h8I9j0'}`;
    writeFileSync(join(dir, 'a.txt'), `token=${key}\n`);
    g('add', '-A');
    g('commit', '-q', '-m', 'plant');
    const r = spawnSync('bash', [script], { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.ok(!r.stdout.includes(key), 'the key is printed');
    assert.ok(!r.stdout.includes('token='), 'the matched line is printed');
    assert.match(r.stdout, /a\.txt:1: \(match hidden\)/);
    assert.match(r.stdout, /history line \d+: \(match hidden\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sr6-secrets: secrets-scan catches staged-only secrets, merge-commit secrets, and modern formats', async () => {
  const { execFileSync, spawnSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const script = join(import.meta.dirname, '..', '..', 'scripts', 'secrets-scan.sh');
  const dir = mkdtempSync(join(tmpdir(), 'secrets-scan-sr6-'));
  try {
    const g = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
    g('init', '-q', '-b', 'main');
    g('config', 'user.email', 't@example.com');
    g('config', 'user.name', 't');
    g('config', 'commit.gpgsign', 'false');
    writeFileSync(join(dir, 'base.txt'), 'clean\n');
    g('add', '-A');
    g('commit', '-q', '-m', 'init');
    // Staged-only secret (working tree reverted to clean)
    const pat = `${'github'}_${'pat'}_${'a'.repeat(30)}`;
    writeFileSync(join(dir, 'base.txt'), `${pat}\n`);
    g('add', 'base.txt');
    writeFileSync(join(dir, 'base.txt'), 'clean\n');
    const stagedRun = spawnSync('bash', [script], { cwd: dir, encoding: 'utf8' });
    assert.equal(stagedRun.status, 1, 'staged-only secret missed');
    assert.ok(!stagedRun.stdout.includes(pat));
    g('checkout', '--', 'base.txt');
    g('reset', '-q', 'HEAD');
    // Merge-commit-only secret (added in a merge commit, then removed on main)
    g('checkout', '-q', '-b', 'side');
    writeFileSync(join(dir, 'side.txt'), 'ok\n');
    g('add', '-A');
    g('commit', '-q', '-m', 'side');
    g('checkout', '-q', 'main');
    writeFileSync(join(dir, 'main.txt'), 'ok\n');
    g('add', '-A');
    g('commit', '-q', '-m', 'main');
    g('merge', '--no-ff', '--no-commit', 'side');
    const pgp = `${'-----BEGIN'} PGP ${'PRIVATE KEY BLOCK-----'}`;
    writeFileSync(join(dir, 'merge.txt'), `${pgp}\n`);
    g('add', 'merge.txt');
    g('commit', '-q', '-m', 'merge with secret');
    rmSync(join(dir, 'merge.txt'));
    g('add', '-A');
    g('commit', '-q', '-m', 'remove secret');
    const mergeRun = spawnSync('bash', [script], { cwd: dir, encoding: 'utf8' });
    assert.equal(mergeRun.status, 1, 'merge-commit secret missed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('flow-land-fix: land.sh detaches .worktrees/fix when feat/<f> was built there and deletes the branch', async () => {
  const { execFileSync, spawnSync } = await import('node:child_process');
  const { chmodSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const script = join(import.meta.dirname, '..', '..', 'scripts', 'land.sh');
  const dir = mkdtempSync(join(tmpdir(), 'land-fix-'));
  const bin = mkdtempSync(join(tmpdir(), 'land-fix-bin-'));
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  writeFileSync(
    join(bin, 'git'),
    `#!/bin/sh\nargs=""\nfor a in "$@"; do [ "$a" = "-S" ] && continue; args="$args '$(printf %s "$a" | sed "s/'/'\\\\''/g")'"; done\neval exec "${realGit}" $args\n`,
  );
  chmodSync(join(bin, 'git'), 0o755);
  writeFileSync(join(bin, 'just'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(bin, 'just'), 0o755);
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  const g = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', env });
  try {
    g('init', '-q', '-b', 'main');
    g('config', 'user.email', 't@example.com');
    g('config', 'user.name', 't');
    g('config', 'commit.gpgsign', 'false');
    writeFileSync(join(dir, '.git', 'info', 'exclude'), '.worktrees/\n');
    writeFileSync(join(dir, 'a.txt'), '1\n');
    g('add', '-A');
    g('commit', '-q', '-m', 'init');
    const mainSha = g('rev-parse', 'main').trim();
    g('worktree', 'add', '-q', '-b', 'feat/f', join(dir, '.worktrees', 'fix'), 'main');
    writeFileSync(join(dir, '.worktrees', 'fix', 'a.txt'), '2\n');
    g('-C', join(dir, '.worktrees', 'fix'), 'add', '-A');
    g('-C', join(dir, '.worktrees', 'fix'), 'commit', '-q', '-m', 'feat');
    const featSha = g('rev-parse', 'feat/f').trim();
    g('checkout', '-q', '-b', 'release/f', 'main');
    g('merge', '--no-ff', '-m', 'merge feat/f', 'feat/f');
    const relSha = g('rev-parse', 'release/f').trim();
    g('checkout', '-q', 'main');
    const state = join(dir, '.git', 'flow-review', 'f');
    mkdirSync(state, { recursive: true });
    writeFileSync(
      join(state, 'summary.txt'),
      `flow-review-summary: 1\nfeature: f\nmain_sha: ${mainSha}\nfeat_sha: ${featSha}\nrelease_sha: ${relSha}\nfull_clean: no\noverall: PASS\n`,
    );
    const r = spawnSync('bash', [script, 'f'], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const head = spawnSync('git', ['-C', join(dir, '.worktrees', 'fix'), 'symbolic-ref', '-q', '--short', 'HEAD'], {
      encoding: 'utf8',
    });
    assert.notEqual(head.status, 0, 'fix worktree should be detached');
    const branches = g('branch', '--list', 'feat/f').trim();
    assert.equal(branches, '', 'feat/f should be deleted');
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test('flow-review-hook: review.sh installs a pre-commit hook that refuses commits on release/* in the main folder', async () => {
  const { execFileSync, spawnSync } = await import('node:child_process');
  const { existsSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const script = join(import.meta.dirname, '..', '..', 'scripts', 'review.sh');
  const dir = mkdtempSync(join(tmpdir(), 'review-hook-'));
  const g = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
  try {
    g('init', '-q', '-b', 'main');
    g('config', 'user.email', 't@example.com');
    g('config', 'user.name', 't');
    g('config', 'commit.gpgsign', 'false');
    mkdirSync(join(dir, '.config'));
    writeFileSync(join(dir, '.config', 'review-steps'), 'ok: true\n');
    writeFileSync(join(dir, 'a.txt'), '1\n');
    g('add', '-A');
    g('commit', '-q', '-m', 'init');
    // Calling review.sh on a missing feature still installs the pre-commit hook before failing preconditions.
    spawnSync('bash', [script, 'missing'], { cwd: dir, encoding: 'utf8' });
    assert.equal(existsSync(join(dir, '.git', 'hooks', 'pre-commit')), true);
    // Commits on release/* in the main folder are refused
    g('checkout', '-q', '-b', 'release/demo');
    writeFileSync(join(dir, 'a.txt'), '2\n');
    g('add', 'a.txt');
    const blocked = spawnSync('git', ['-C', dir, 'commit', '-q', '-m', 'oops'], { encoding: 'utf8' });
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stderr, /refusing to commit on release\/demo/);
    // Commits on main still succeed
    g('reset', '-q', 'HEAD');
    g('checkout', '-q', '--', 'a.txt');
    g('checkout', '-q', 'main');
    writeFileSync(join(dir, 'a.txt'), '3\n');
    g('add', 'a.txt');
    const allowed = spawnSync('git', ['-C', dir, 'commit', '-q', '-m', 'ok'], { encoding: 'utf8' });
    assert.equal(allowed.status, 0, allowed.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
