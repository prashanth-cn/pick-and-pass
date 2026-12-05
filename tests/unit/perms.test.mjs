import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { installHost, runtimeFiles } from '../../bridge/install.mjs';
import { log } from '../../bridge/log.mjs';
import { addAttachment, stage } from '../../bridge/store.mjs';
import { sendTo } from '../../bridge/targets/index.mjs';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8)]);
const NOW = new Date('2026-11-26T10:15:00Z');
const ID = '1bfd1b66-aa7a-4ad5-adf2-e6ea5c08ba48';

// Everything under `home`: [relative path, is a directory, mode].
const walk = (home, dir = home) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    const st = lstatSync(path);
    const row = [relative(home, path), st.isDirectory(), st.mode & 0o777];
    return st.isDirectory() ? [row, ...walk(home, path)] : [row];
  });

// L7: the mod's own heartbeat and ack files get the default mode ($.fs.write takes none), so they are exempt;
// the folders around them are the bridge's and stay 0700.
const modWrites = (rel) =>
  /^mod\/sessions\/[^/]+\.json$/.test(rel) || /^mod\/inbox\/[^/]+\/[0-9a-f]{16}\.ack\.json$/.test(rel);

function check(home, rows, label) {
  assert.ok(rows.length > 0, label);
  for (const [rel, isDir, mode] of rows) {
    if (isDir) assert.equal(mode, 0o700, `${label}: folder ${rel} is ${mode.toString(8)}`);
    else if (!modWrites(rel)) assert.equal(mode, 0o600, `${label}: file ${rel} is ${mode.toString(8)}`);
  }
}

test('perm-a: after stage, attach, desktop message.txt and a mod send in a temp home, every folder is 0700 and every bridge-written file 0600', async () => {
  const home = mkdtempSync(join(tmpdir(), 'p2c-perm-'));
  const pick = {
    url: 'https://example.com/p',
    selector: '#a',
    tag: 'img',
    rect: { x: 0, y: 0, width: 1, height: 1 },
    viewport: { width: 10, height: 10 },
    scale: 1,
    clipped: false,
    region: false,
    shotPng: PNG.toString('base64'),
    html: '<img>',
    image: { url: 'https://example.com/a.png', mime: 'image/png', base64: PNG.toString('base64') },
  };
  const { pickId, dir } = stage(home, pick, NOW);
  addAttachment(home, pickId, 'note.txt', Buffer.from('hello'));
  addAttachment(home, pickId, 'shot.png', PNG);

  let duringDesktop = [];
  const run = async (file) => {
    if (file === 'osascript') duringDesktop = walk(home);
    return { code: 0, stdout: 'ok', stderr: '' };
  };
  const config = { home, ackTimeoutMs: 300, bins: { osascript: 'osascript', open: 'open' }, desktopApp: tmpdir() };
  await sendTo({ platform: 'darwin', run, config }, { kind: 'desktop' }, { text: 'hi', dir });
  assert.ok(
    duringDesktop.some(([rel]) => rel === `picks/${pickId}/message.txt`),
    'desktop message.txt was seen during osascript',
  );

  // The mod target: a heartbeat the mod would write (default mode), then a send answered by the mod's ack.
  const sessions = join(home, 'mod', 'sessions');
  mkdirSync(sessions, { recursive: true });
  const beat = join(sessions, `${ID}.json`);
  writeFileSync(beat, JSON.stringify({ v: 1, id: ID, cwd: '/work/app', state: 'idle' }));
  utimesSync(beat, new Date(NOW.getTime() - 1000), new Date(NOW.getTime() - 1000));
  let during = [];
  const ctx = {
    run,
    config,
    now: () => NOW,
    sleep: async () => {
      // The message file exists only while the send waits: look at it now, then answer it like the mod.
      const inbox = join(home, 'mod', 'inbox', ID);
      during = walk(home);
      const msg = readdirSync(inbox).find((n) => /^[0-9a-f]{16}\.json$/.test(n));
      writeFileSync(
        join(inbox, `${msg.slice(0, 16)}.ack.json`),
        JSON.stringify({ v: 1, id: msg.slice(0, 16), ok: true }),
      );
    },
  };
  await sendTo(ctx, { kind: 'mod', modId: ID, label: 'L' }, { text: 'hi', submit: true });
  assert.ok(
    during.some(([rel]) => /^mod\/inbox\/[^/]+\/[0-9a-f]{16}\.json$/.test(rel)),
    'the message file was seen while the send waited',
  );

  // bridge.log (log.mjs) is written by the bridge: 0600, in the 0700 home.
  log(home, { t: NOW.toISOString(), op: 'ping', ms: 1, ok: true });
  const rows = walk(home);
  assert.equal(rows.find(([rel]) => rel === 'bridge.log')?.[2], 0o600, 'bridge.log is 0600');
  for (const want of ['picks', `picks/${pickId}/attachments`, 'mod/inbox']) {
    assert.ok(
      rows.some(([rel]) => rel === want),
      `${want} exists`,
    );
  }
  assert.ok(!rows.some(([rel]) => rel === `picks/${pickId}/message.txt`), 'desktop message.txt was deleted');
  check(home, duringDesktop, 'during the desktop send');
  check(home, during, 'during the mod send');
  check(home, rows, 'after');
});

const SRC = new URL('../../bridge/', import.meta.url).pathname;
const modeOf = (path) => lstatSync(path).mode & 0o777;

// L7 for the installed host (macOS/Linux): the bridge folder is 0700; config.json (the bridge's own file) is 0600;
// host.sh is owner-only and executable, 0700; the copied .mjs files are never writable by group or others, inside the 0700 folder;
// the host manifest sits in the browser's own folder, readable by the browser, never writable by group or others.
test('perm-b: installHost in a temp base gives a 0700 bridge folder, 0600 config.json, 0700 host.sh and no group/other write bits elsewhere', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'p2c-permb-')));
  const base = join(root, 'Application Support', 'pick-and-pass');
  const nmh = join(root, 'NativeMessagingHosts');
  const config = { extensionId: 'a'.repeat(32), version: '1', home: join(root, 'home'), retentionDays: 7, bins: {} };
  const { dest, hostSh, manifestFile } = installHost({ src: SRC, base, nmh, node: process.execPath, config });
  assert.equal(modeOf(dest), 0o700, 'bridge folder');
  assert.equal(modeOf(join(dest, 'config.json')), 0o600, 'config.json');
  assert.equal(hostSh, join(dest, 'host.sh'));
  assert.equal(modeOf(hostSh), 0o700, 'host.sh');
  for (const f of runtimeFiles(SRC)) assert.equal(modeOf(join(dest, f)) & 0o022, 0, `${f} is not group/other writable`);
  assert.equal(modeOf(manifestFile) & 0o022, 0, 'host manifest is not group/other writable');
  // A reinstall over a loose folder tightens it again.
  installHost({ src: SRC, base, nmh, node: process.execPath, config });
  assert.equal(modeOf(dest), 0o700);
  assert.equal(modeOf(join(dest, 'config.json')), 0o600);
});
