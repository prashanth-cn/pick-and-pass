import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  extractChangelogSection,
  loadCwsCredentials,
  parseArgs,
  parseEnvFile,
  promoteChangelog,
  publishToChromeWebStore,
} from '../../scripts/release.mjs';

const SCRIPT = fileURLToPath(new URL('../../scripts/release.mjs', import.meta.url));

test('rel-a: parseArgs parses semver, strips leading v, parses flags, and rejects bad input', () => {
  assert.deepEqual(parseArgs(['v0.2.0', '--dry-run', '--skip-cws', '--draft-cws']), {
    version: '0.2.0',
    dryRun: true,
    skipCheck: false,
    skipGithub: false,
    skipNpm: false,
    skipCws: true,
    draftCws: true,
    skipInstall: false,
    setupCws: false,
    help: false,
  });
  assert.equal(parseArgs(['--setup-cws']).setupCws, true);
  assert.throws(() => parseArgs(['1.2']), /not a valid semver/);
  assert.throws(() => parseArgs(['--nope']), /Unknown flag/);
});

test('rel-b: parseEnvFile and loadCwsCredentials read file and prefer env overrides', () => {
  assert.deepEqual(parseEnvFile('# comment\nA=1\nB="two"\nC=\'three\'\n'), { A: '1', B: 'two', C: 'three' });
  const dir = mkdtempSync(join(tmpdir(), 'pap-rel-'));
  try {
    const f = join(dir, 'credentials.env');
    writeFileSync(f, 'CWS_CLIENT_ID=file-id\nCWS_CLIENT_SECRET=file-sec\nCWS_REFRESH_TOKEN=file-tok\n');
    assert.deepEqual(loadCwsCredentials({ env: {}, credsFile: f }), {
      clientId: 'file-id',
      clientSecret: 'file-sec',
      refreshToken: 'file-tok',
    });
    assert.deepEqual(loadCwsCredentials({ env: { CWS_CLIENT_ID: 'env-id' }, credsFile: f }), {
      clientId: 'env-id',
      clientSecret: 'file-sec',
      refreshToken: 'file-tok',
    });
    assert.equal(loadCwsCredentials({ env: {}, credsFile: join(dir, 'missing.env') }), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('rel-c: extractChangelogSection and promoteChangelog handle Unreleased and versioned headings', () => {
  const sample = '# Changelog\n\n## [Unreleased]\n\n- Added foo\n\n## [0.1.0] - 2026-12-07\n\n- Initial release\n';
  assert.equal(extractChangelogSection(sample, '0.1.0'), '- Initial release');
  assert.equal(extractChangelogSection(sample, '0.2.0'), null);
  const promoted = promoteChangelog(sample, '0.2.0', '2026-12-10');
  assert.equal(promoted.changed, true);
  assert.match(promoted.text, /^## \[0\.2\.0\] - 2026-12-10$/m);
  assert.equal(extractChangelogSection(promoted.text, '0.2.0'), '- Added foo');
  assert.equal(promoteChangelog(promoted.text, '0.2.0').changed, false);
});

test('rel-d: publishToChromeWebStore exchanges token, uploads zip, and publishes (or stops at draft)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pap-cws-'));
  try {
    const zip = join(dir, 'ext.zip');
    writeFileSync(zip, Buffer.from('PK\x03\x04fake'));
    const calls = [];
    const okFetch = async (url, init) => {
      calls.push({ url, method: init.method });
      if (url.includes('oauth2.googleapis.com')) {
        return { ok: true, status: 200, json: async () => ({ access_token: 'tok-123' }) };
      }
      if (url.includes('/upload/chromewebstore/')) {
        return { ok: true, status: 200, json: async () => ({ uploadState: 'SUCCESS' }) };
      }
      if (url.endsWith('/publish')) {
        return { ok: true, status: 200, json: async () => ({ status: ['OK'] }) };
      }
      throw new Error(`unexpected url ${url}`);
    };
    const creds = { clientId: 'cid', clientSecret: 'csec', refreshToken: 'rtok' };
    const full = await publishToChromeWebStore({
      itemId: 'enfeeikjjmfcfcolidmhdkngdaojljjb',
      zipPath: zip,
      creds,
      fetchImpl: okFetch,
    });
    assert.deepEqual(full, { uploaded: true, published: true, uploadState: 'SUCCESS', status: ['OK'] });
    assert.equal(calls.length, 3);

    calls.length = 0;
    const draft = await publishToChromeWebStore({
      itemId: 'enfeeikjjmfcfcolidmhdkngdaojljjb',
      zipPath: zip,
      creds,
      draftOnly: true,
      fetchImpl: okFetch,
    });
    assert.deepEqual(draft, { uploaded: true, published: false, uploadState: 'SUCCESS' });
    assert.equal(calls.length, 2);

    const failUpload = async (url) =>
      url.includes('oauth2')
        ? { ok: true, status: 200, json: async () => ({ access_token: 'tok-123' }) }
        : {
            ok: true,
            status: 200,
            json: async () => ({ uploadState: 'FAILURE', itemError: [{ error_detail: 'bad zip' }] }),
          };
    await assert.rejects(
      publishToChromeWebStore({
        itemId: 'enfeeikjjmfcfcolidmhdkngdaojljjb',
        zipPath: zip,
        creds,
        fetchImpl: failUpload,
      }),
      /CWS upload failed.*bad zip/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('rel-e: release.mjs --dry-run exits 0 and prints planned steps', () => {
  const out = execFileSync(process.execPath, [SCRIPT, '--dry-run'], { encoding: 'utf8' });
  assert.match(out, /DRY RUN/);
  assert.match(out, /scripts\/package\.mjs/);
});
