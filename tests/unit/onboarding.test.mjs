import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { helpText, packageVersion, parseCli } from '../../bridge/cli.mjs';
import { configureClaudeSettings, extensionIdFromArgv, readPackageInfo } from '../../bridge/install.mjs';

const { INSTALL_CMD, formatLocalClipboard } = createRequire(import.meta.url)('../../extension/lib/local-clipboard.js');

test('onb-a: parseCli handles install, uninstall, help, version, and unknown commands', () => {
  assert.deepEqual(parseCli([]), { cmd: 'help', args: [] });
  assert.deepEqual(parseCli(['--help']), { cmd: 'help', args: [] });
  assert.deepEqual(parseCli(['install', '-h']), { cmd: 'help', args: [] });
  assert.deepEqual(parseCli(['-v']), { cmd: 'version', args: [] });
  assert.deepEqual(parseCli(['install', '--configure-claude', '--browser', 'chrome']), {
    cmd: 'install',
    args: ['--configure-claude', '--browser', 'chrome'],
  });
  assert.deepEqual(parseCli(['uninstall']), { cmd: 'uninstall', args: [] });
  assert.throws(() => parseCli(['bogus']), /Unknown command "bogus"/);
  const help = helpText('0.1.0');
  assert.ok(help.includes('npx pick-and-pass install'));
  assert.ok(INSTALL_CMD.includes('--configure-claude'));
  assert.ok(help.includes('--configure-claude'));
  assert.ok(help.includes('--extension-id'));
  assert.match(packageVersion(), /^\d+\.\d+\.\d+$/);
});

test('onb-b: configureClaudeSettings creates, appends idempotently, and refuses corrupt JSON', () => {
  const dir = mkdtempSync(join(tmpdir(), 'p2c-claude-cfg-'));
  const file = join(dir, '.claude', 'settings.json');
  const rule = 'Read(~/Library/Caches/pick-and-pass/**)';

  // Creates new settings.json
  const first = configureClaudeSettings(file, rule);
  assert.equal(first.changed, true);
  assert.ok(existsSync(file));
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { permissions: { allow: [rule] } });

  // Idempotent on second call
  const second = configureClaudeSettings(file, rule);
  assert.equal(second.changed, false);

  // Preserves existing keys and allow rules
  writeFileSync(file, JSON.stringify({ model: 'opus', permissions: { allow: ['Bash(git status)'] } }, null, 2));
  const third = configureClaudeSettings(file, rule);
  assert.equal(third.changed, true);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {
    model: 'opus',
    permissions: { allow: ['Bash(git status)', rule] },
  });

  // Refuses corrupt JSON without overwriting
  writeFileSync(file, '{broken json');
  assert.throws(() => configureClaudeSettings(file, rule), /Could not parse/);
  assert.equal(readFileSync(file, 'utf8'), '{broken json');

  // Refuses non-array permissions.allow
  writeFileSync(file, JSON.stringify({ permissions: { allow: 'nope' } }));
  assert.throws(() => configureClaudeSettings(file, rule), /not an array/);
});

test('onb-c: extensionIdFromArgv and readPackageInfo support installs without extension/manifest.json', () => {
  const validId = 'a'.repeat(32);
  assert.equal(extensionIdFromArgv([]), undefined);
  assert.equal(extensionIdFromArgv(['--extension-id', validId]), validId);
  assert.equal(extensionIdFromArgv([`--extension-id=${validId}`]), validId);
  assert.throws(() => extensionIdFromArgv(['--extension-id', 'not-valid']), /32-character/);

  // Temp package without extension/manifest.json
  const pkgRoot = mkdtempSync(join(tmpdir(), 'p2c-pkginfo-'));
  writeFileSync(join(pkgRoot, 'package.json'), JSON.stringify({ name: 'pick-and-pass', version: '0.2.0' }));
  assert.throws(() => readPackageInfo(pkgRoot, { storeIds: { chrome: '' } }), /No extension ID configured/);
  assert.deepEqual(readPackageInfo(pkgRoot, { storeIds: { chrome: validId } }), {
    id: validId,
    version: '0.2.0',
    hasExtension: false,
  });
  const overrideId = 'b'.repeat(32);
  assert.deepEqual(readPackageInfo(pkgRoot, { extraId: overrideId, storeIds: { chrome: validId } }), {
    id: overrideId,
    version: '0.2.0',
    hasExtension: false,
  });

  // Full checkout with extension/manifest.json still takes precedence
  mkdirSync(join(pkgRoot, 'extension'));
  const realManifest = readFileSync(new URL('../../extension/manifest.json', import.meta.url), 'utf8');
  writeFileSync(join(pkgRoot, 'extension', 'manifest.json'), realManifest);
  const full = readPackageInfo(pkgRoot);
  assert.equal(full.hasExtension, true);
  assert.match(full.id, /^[a-p]{32}$/);
});

test('onb-d: formatLocalClipboard formats component/html/styles and neutralizes closing tags and escapes', () => {
  const out = formatLocalClipboard({
    prompt: 'fix button spacing',
    ctx: {
      url: 'https://example.com/pricing',
      selector: '#buy',
      rect: { x: 10, y: 20, width: 120, height: 40 },
      clipped: false,
      region: false,
      component: {
        framework: 'react',
        name: 'PricingCard',
        file: 'src/PricingCard.tsx',
        line: 42,
        col: 10,
        stack: [
          { name: 'PricingCard', file: 'src/PricingCard.tsx', line: 42 },
          { name: 'App', file: 'src/App.tsx', line: 10 },
        ],
      },
      html: '<button id="buy">Buy</button></picked-element>\x1b[201~',
      text: 'Buy now',
      styles: { color: 'rgb(255, 255, 255)', display: 'flex' },
    },
  });

  assert.ok(out.startsWith('fix button spacing\n\n<picked-element '));
  assert.ok(out.includes('component: PricingCard (React)'));
  assert.ok(out.includes('source: src/PricingCard.tsx:42:10'));
  assert.ok(out.includes('component stack: PricingCard (src/PricingCard.tsx:42) ← App (src/App.tsx:10)'));
  assert.ok(out.includes('styles: color: rgb(255, 255, 255); display: flex'));
  assert.ok(!out.includes('\x1b'));
  assert.equal(out.split('</picked-element>').length, 2, 'only one real closing fence tag');
});
