#!/usr/bin/env node
// Local terminal release workflow for Pick and Pass (zero external dependencies).
// Usage:
//   node scripts/release.mjs [<x.y.z>] [--dry-run] [--skip-check] [--skip-npm] [--skip-cws] [--skip-github] [--skip-install] [--draft-cws]
//   node scripts/release.mjs --setup-cws
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { STORE_IDS } from '../bridge/extension-id.mjs';
import { bump } from './bump.mjs';

const REPO = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const DEFAULT_CREDS_FILE = join(homedir(), '.config', 'cws-release', 'credentials.env');

export function helpText() {
  return [
    'Pick and Pass local release workflow',
    '',
    'Usage:',
    '  just release [<x.y.z>] [options]',
    '  npm run release -- [<x.y.z>] [options]',
    '  just release --setup-cws',
    '',
    'Options:',
    '  --dry-run       Print planned steps without modifying files, tags, npm, GitHub, or CWS',
    '  --skip-check    Skip `just check`, `claude plugin validate`, and `secrets-scan.sh`',
    '  --skip-github   Skip creating/pushing the git tag and GitHub Release',
    '  --skip-npm      Skip `npm publish --access public`',
    '  --skip-cws      Skip Chrome Web Store API upload/publish',
    '  --draft-cws     Upload zip to Chrome Web Store draft without calling /publish',
    '  --skip-install  Skip refreshing the local bridge via `node bridge/install.mjs`',
    '  --setup-cws     Save shared CWS OAuth credentials to ~/.config/cws-release/credentials.env (0600)',
    '  -h, --help      Show this help text',
    '',
    'Chrome Web Store credentials (shared across extensions):',
    `  Loaded from env or ${DEFAULT_CREDS_FILE}:`,
    '    CWS_CLIENT_ID, CWS_CLIENT_SECRET, CWS_REFRESH_TOKEN',
  ].join('\n');
}

export function parseArgs(argv) {
  const opts = {
    version: null,
    dryRun: false,
    skipCheck: false,
    skipGithub: false,
    skipNpm: false,
    skipCws: false,
    draftCws: false,
    skipInstall: false,
    setupCws: false,
    help: false,
  };
  for (const arg of argv) {
    if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--skip-check') opts.skipCheck = true;
    else if (arg === '--skip-github') opts.skipGithub = true;
    else if (arg === '--skip-npm') opts.skipNpm = true;
    else if (arg === '--skip-cws') opts.skipCws = true;
    else if (arg === '--draft-cws') opts.draftCws = true;
    else if (arg === '--skip-install') opts.skipInstall = true;
    else if (arg === '--setup-cws') opts.setupCws = true;
    else if (arg.startsWith('-')) throw new Error(`Unknown flag: ${arg}`);
    else if (!opts.version) opts.version = arg.replace(/^v/, '');
    else throw new Error(`Unexpected argument: ${arg}`);
  }
  if (opts.version && !SEMVER.test(opts.version)) {
    throw new Error(`"${opts.version}" is not a valid semver version like 0.1.1`);
  }
  return opts;
}

export function parseEnvFile(text) {
  const out = {};
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

export function loadCwsCredentials({ env = process.env, credsFile = DEFAULT_CREDS_FILE } = {}) {
  const fileVals = existsSync(credsFile) ? parseEnvFile(readFileSync(credsFile, 'utf8')) : {};
  const clientId = env.CWS_CLIENT_ID || fileVals.CWS_CLIENT_ID || '';
  const clientSecret = env.CWS_CLIENT_SECRET || fileVals.CWS_CLIENT_SECRET || '';
  const refreshToken = env.CWS_REFRESH_TOKEN || fileVals.CWS_REFRESH_TOKEN || '';
  if (!clientId || !clientSecret || !refreshToken) return null;
  return { clientId, clientSecret, refreshToken };
}

// Extracts the markdown section for `version` from CHANGELOG.md, or returns null if absent.
export function extractChangelogSection(changelogText, version) {
  const lines = String(changelogText ?? '').split(/\r?\n/);
  const heading = `## [${version}]`;
  const start = lines.findIndex((l) => l === heading || l.startsWith(`${heading} `));
  if (start === -1) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i].startsWith('## [')) {
      end = i;
      break;
    }
  }
  return lines
    .slice(start + 1, end)
    .join('\n')
    .trim();
}

// Promotes `## [Unreleased]` to `## [<version>] - YYYY-MM-DD` when releasing a new version.
export function promoteChangelog(changelogText, version, date = new Date().toISOString().slice(0, 10)) {
  if (extractChangelogSection(changelogText, version)) return { text: changelogText, changed: false };
  if (!/^## \[Unreleased\]$/m.test(changelogText)) return { text: changelogText, changed: false };
  const text = changelogText.replace(/^## \[Unreleased\]$/m, `## [${version}] - ${date}`);
  return { text, changed: true };
}

function runInherited(file, args, { cwd = REPO, dryRun = false } = {}) {
  const pretty = [file, ...args].join(' ');
  console.log(`\n→ ${pretty}`);
  if (dryRun) return;
  const r = spawnSync(file, args, { cwd, stdio: 'inherit' });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`Command failed (${r.status}): ${pretty}`);
}

function runCapture(file, args, { cwd = REPO } = {}) {
  return execFileSync(file, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function gitTagExists(tag) {
  const r = spawnSync('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}`], { cwd: REPO, stdio: 'ignore' });
  return r.status === 0;
}

function npmVersionPublished(name, version) {
  const r = spawnSync('npm', ['view', `${name}@${version}`, 'version'], {
    cwd: REPO,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return r.status === 0 && r.stdout.trim() === version;
}

function ghReleaseExists(tag) {
  const r = spawnSync('gh', ['release', 'view', tag], { cwd: REPO, stdio: 'ignore' });
  return r.status === 0;
}

export async function publishToChromeWebStore({ itemId, zipPath, creds, draftOnly = false, fetchImpl = fetch }) {
  if (!itemId) throw new Error('STORE_IDS.chrome is empty in bridge/extension-id.mjs');
  const tokenRes = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      refresh_token: creds.refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  const tokenJson = await tokenRes.json();
  if (!tokenRes.ok || !tokenJson.access_token) {
    throw new Error(
      `CWS OAuth token exchange failed (${tokenRes.status}): ${tokenJson.error_description || tokenJson.error || 'unknown'}`,
    );
  }
  const accessToken = tokenJson.access_token;

  const zipBytes = readFileSync(zipPath);
  const uploadRes = await fetchImpl(`https://www.googleapis.com/upload/chromewebstore/v1.1/items/${itemId}`, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${accessToken}`,
      'x-goog-api-version': '2',
      'content-type': 'application/zip',
    },
    body: zipBytes,
  });
  const uploadJson = await uploadRes.json();
  if (!uploadRes.ok || uploadJson.uploadState === 'FAILURE') {
    const detail = (uploadJson.itemError ?? []).map((e) => e.error_detail).join('; ') || JSON.stringify(uploadJson);
    throw new Error(`CWS upload failed (${uploadRes.status}): ${detail}`);
  }

  if (draftOnly) return { uploaded: true, published: false, uploadState: uploadJson.uploadState };

  const pubRes = await fetchImpl(`https://www.googleapis.com/chromewebstore/v1.1/items/${itemId}/publish`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${accessToken}`,
      'x-goog-api-version': '2',
      'content-length': '0',
    },
  });
  const pubJson = await pubRes.json();
  if (!pubRes.ok || (pubJson.status && !pubJson.status.includes('OK'))) {
    throw new Error(`CWS publish failed (${pubRes.status}): ${JSON.stringify(pubJson)}`);
  }
  return { uploaded: true, published: true, uploadState: uploadJson.uploadState, status: pubJson.status };
}

async function setupCwsCredentials(credsFile = DEFAULT_CREDS_FILE) {
  console.log('Chrome Web Store OAuth setup (shared across Pick and Pass, CleanTube, and future extensions)');
  console.log('');
  console.log('1. Open Google Cloud Console → APIs & Services → Library → enable "Chrome Web Store API".');
  console.log('2. Create an OAuth 2.0 Client ID (Desktop app) under APIs & Services → Credentials.');
  console.log('3. Authorize your publisher account (prashicn@gmail.com) for scope:');
  console.log('   https://www.googleapis.com/auth/chromewebstore');
  console.log(
    '   and exchange the code for a refresh_token (or via Google OAuth Playground with your client ID/secret).',
  );
  console.log('');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const clientId = (await rl.question('CWS_CLIENT_ID: ')).trim();
    const clientSecret = (await rl.question('CWS_CLIENT_SECRET: ')).trim();
    const refreshToken = (await rl.question('CWS_REFRESH_TOKEN: ')).trim();
    if (!clientId || !clientSecret || !refreshToken) {
      throw new Error('All three values (CWS_CLIENT_ID, CWS_CLIENT_SECRET, CWS_REFRESH_TOKEN) are required.');
    }
    mkdirSync(dirname(credsFile), { recursive: true, mode: 0o700 });
    const body = [
      '# Shared Chrome Web Store Publish API credentials (mode 0600)',
      `CWS_CLIENT_ID=${clientId}`,
      `CWS_CLIENT_SECRET=${clientSecret}`,
      `CWS_REFRESH_TOKEN=${refreshToken}`,
      '',
    ].join('\n');
    writeFileSync(credsFile, body, { mode: 0o600 });
    chmodSync(credsFile, 0o600);
    console.log(`\nSaved credentials (0600) to ${credsFile}`);
  } finally {
    rl.close();
  }
}

export async function runRelease(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (opts.help) {
    console.log(helpText());
    return;
  }
  if (opts.setupCws) {
    await setupCwsCredentials();
    return;
  }

  const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));
  const targetVersion = opts.version ?? pkg.version;
  const tag = `v${targetVersion}`;
  const zipPath = join(REPO, 'dist', `pick-and-pass-${targetVersion}.zip`);

  console.log(`=== Pick and Pass release ${tag}${opts.dryRun ? ' (DRY RUN)' : ''} ===`);

  // 1. Ensure clean git working tree on main
  const branch = runCapture('git', ['rev-parse', '--abbrev-ref', 'HEAD']);
  const dirty = runCapture('git', ['status', '--porcelain']);
  if (branch !== 'main') {
    const msg = `Must release from main branch (currently on ${branch})`;
    if (opts.dryRun) console.log(`[dry-run warning] ${msg}`);
    else throw new Error(msg);
  }
  if (dirty) {
    const msg = 'Working tree has uncommitted changes. Commit or stash them before releasing.';
    if (opts.dryRun) console.log(`[dry-run warning] ${msg}`);
    else throw new Error(msg);
  }

  // 2. Bump version + promote CHANGELOG if releasing a new version
  if (targetVersion !== pkg.version) {
    console.log(`\n→ Bump version ${pkg.version} → ${targetVersion}`);
    if (!opts.dryRun) {
      bump(REPO, targetVersion);
      const clPath = join(REPO, 'CHANGELOG.md');
      const promoted = promoteChangelog(readFileSync(clPath, 'utf8'), targetVersion);
      if (promoted.changed) writeFileSync(clPath, promoted.text);
      runInherited('git', [
        'add',
        'extension/manifest.json',
        'mod/.claude-plugin/plugin.json',
        '.claude-plugin/marketplace.json',
        'package.json',
        'CHANGELOG.md',
      ]);
      runInherited('git', ['commit', '-S', '-m', `Bump version to ${targetVersion}`]);
    }
  } else {
    console.log(`\n→ Version already at ${targetVersion} (no bump commit needed)`);
  }

  // 3. Full verification suite
  if (!opts.skipCheck) {
    runInherited('npx', ['biome', 'ci', '.'], { dryRun: opts.dryRun });
    runInherited('node', ['--test', 'tests/unit/**/*.test.mjs'], { dryRun: opts.dryRun });
    runInherited('node', ['--test', '--test-timeout=60000', 'tests/dom/**/*.test.mjs'], { dryRun: opts.dryRun });
    runInherited('node', ['--test', '--test-timeout=120000', 'tests/e2e/**/*.test.mjs'], { dryRun: opts.dryRun });
    runInherited('claude', ['plugin', 'validate', '--strict', 'mod'], { dryRun: opts.dryRun });
    runInherited('claude', ['plugin', 'validate', '--strict', '.'], { dryRun: opts.dryRun });
    runInherited('scripts/secrets-scan.sh', [], { dryRun: opts.dryRun });
  } else {
    console.log('\n→ Skipping checks (--skip-check)');
  }

  // 4. Build store zip
  runInherited('node', ['scripts/package.mjs'], { dryRun: opts.dryRun });

  // 5. Signed git tag, push, and GitHub Release
  if (!opts.skipGithub) {
    if (gitTagExists(tag)) {
      console.log(`\n→ Git tag ${tag} already exists (skipping tag creation)`);
    } else {
      runInherited('git', ['tag', '-s', tag, '-m', `Pick and Pass ${tag}`], { dryRun: opts.dryRun });
    }
    runInherited('git', ['push', 'origin', 'main'], { dryRun: opts.dryRun });
    runInherited('git', ['push', 'origin', tag], { dryRun: opts.dryRun });

    if (ghReleaseExists(tag)) {
      console.log(`\n→ GitHub Release ${tag} already exists (skipping)`);
    } else {
      const notes =
        extractChangelogSection(readFileSync(join(REPO, 'CHANGELOG.md'), 'utf8'), targetVersion) ??
        `Pick and Pass ${tag}`;
      runInherited('gh', ['release', 'create', tag, zipPath, '--title', `Pick and Pass ${tag}`, '--notes', notes], {
        dryRun: opts.dryRun,
      });
    }
  } else {
    console.log('\n→ Skipping GitHub tag & release (--skip-github)');
  }

  // 6. Publish to npm
  if (!opts.skipNpm) {
    if (npmVersionPublished(pkg.name, targetVersion)) {
      console.log(`\n→ npm ${pkg.name}@${targetVersion} is already published (skipping)`);
    } else {
      runInherited('npm', ['publish', '--access', 'public'], { dryRun: opts.dryRun });
    }
  } else {
    console.log('\n→ Skipping npm publish (--skip-npm)');
  }

  // 7. Upload & publish to Chrome Web Store via API
  if (!opts.skipCws) {
    const creds = loadCwsCredentials();
    if (!creds) {
      console.log(
        `\n→ Chrome Web Store API credentials not found in env or ${DEFAULT_CREDS_FILE}. Run "just release --setup-cws" once to enable automatic CWS uploads.`,
      );
    } else if (opts.dryRun) {
      console.log(
        `\n→ [dry-run] Would upload ${zipPath} to Chrome Web Store item ${STORE_IDS.chrome}${opts.draftCws ? ' (draft only)' : ' and publish'}`,
      );
    } else {
      console.log(`\n→ Uploading ${zipPath} to Chrome Web Store (${STORE_IDS.chrome})...`);
      const res = await publishToChromeWebStore({
        itemId: STORE_IDS.chrome,
        zipPath,
        creds,
        draftOnly: opts.draftCws,
      });
      console.log(
        res.published
          ? `✓ Chrome Web Store published (${res.uploadState}, status: ${(res.status ?? []).join(', ')})`
          : `✓ Chrome Web Store draft uploaded (${res.uploadState})`,
      );
    }
  } else {
    console.log('\n→ Skipping Chrome Web Store upload (--skip-cws)');
  }

  // 8. Refresh local bridge install
  if (!opts.skipInstall) {
    runInherited('node', ['bridge/install.mjs'], { dryRun: opts.dryRun });
  }

  console.log(`\n✓ Release ${tag}${opts.dryRun ? ' dry-run' : ''} complete.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runRelease().catch((err) => {
    console.error(`\nrelease failed: ${err.message}`);
    process.exit(1);
  });
}
