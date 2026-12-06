import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { makeFakeRex } from '../fixtures/fake-rex-setup.mjs';
import { launchWithExtension } from './harness.mjs';

let h;
let home;
let fake;
let page;

const optionsUrl = () => `chrome-extension://${h.extensionId}/options.html`;
const statusText = () => page.locator('#bridge').textContent();

before(async () => {
  home = mkdtempSync(join(tmpdir(), 'p2c-home-'));
  fake = makeFakeRex();
  // process.execPath stands in for an installed claude binary (ping only checks that the file exists)
  h = await launchWithExtension({ env: { PAP_HOME: home, ...fake.env, PAP_CLAUDE_BIN: process.execPath } });
  page = await h.context.newPage();
  await page.goto(optionsUrl());
});

after(async () => {
  await h?.close();
});

test('the status line shows the bridge version and what it found', async () => {
  await page.waitForFunction(() => document.querySelector('#bridge').textContent.startsWith('Bridge OK'));
  assert.equal(await statusText(), 'Bridge OK (v0.1.0), rex found, claude found');
});

test('the shortcut line shows the bound shortcut', async () => {
  const bound = await h.sw.evaluate(async () => (await chrome.commands.getAll()).find((c) => c.name === 'start-pick'));
  assert.equal(await page.locator('#shortcut').textContent(), bound.shortcut || 'not set');
});

test('the shortcut button opens the extension shortcuts page', async () => {
  // The extension has no "tabs" permission, so no API reports the chrome:// tab's address (Playwright sees about:blank
  // while it loads). The page's call is recorded instead; it still goes through, so a tab opens.
  await page.evaluate(() => {
    const create = chrome.tabs.create.bind(chrome.tabs);
    window.created = [];
    chrome.tabs.create = (props, ...rest) => {
      window.created.push(props);
      return create(props, ...rest);
    };
  });
  const opened = h.context.waitForEvent('page');
  await page.locator('#change-shortcut').click();
  const tab = await opened;
  assert.deepEqual(await page.evaluate(() => window.created), [{ url: 'chrome://extensions/shortcuts' }]);
  await tab.close();
});

test('keep days: saved, sent with the next request, and used by the sweep', async () => {
  const old = join(home, 'picks', '20260101-000000-abcdef');
  mkdirSync(old, { recursive: true });
  const t = new Date(Date.now() - 3 * 86_400_000);
  utimesSync(old, t, t);
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#bridge').textContent.startsWith('Bridge OK'));
  assert.equal(await page.locator('#days').inputValue(), '7');
  assert.ok(existsSync(old), 'the default of 7 days keeps a 3-day-old pick');

  await page.locator('#days').fill('1');
  await page.locator('#days').dispatchEvent('change');
  const start = Date.now();
  while (existsSync(old) && Date.now() - start < 5000) await new Promise((r) => setTimeout(r, 50));
  assert.ok(!existsSync(old), 'the next request carried retentionDays 1 and the host swept');
  assert.equal(await h.sw.evaluate(async () => (await chrome.storage.local.get('retentionDays')).retentionDays), 1);

  await page.reload();
  assert.equal(await page.locator('#days').inputValue(), '1');
});

test('keep days: an invalid value is refused and not saved', async () => {
  await page.locator('#days').fill('31');
  await page.locator('#days').dispatchEvent('change');
  assert.equal(await page.locator('#days-note').textContent(), 'Enter a whole number from 1 to 30.');
  assert.equal(await h.sw.evaluate(async () => (await chrome.storage.local.get('retentionDays')).retentionDays), 1);
});

test('Press Enter here sets the prompt checkbox default', async () => {
  const promptChecked = async () => {
    const p = await h.context.newPage();
    await p.goto(`chrome-extension://${h.extensionId}/prompt.html`);
    // init() sets the box from storage; wait until the saved value has been applied
    await p.waitForFunction(
      async () =>
        (await chrome.storage.local.get({ submit: true })).submit === document.querySelector('#submit').checked,
    );
    const v = await p.locator('#submit').isChecked();
    await p.close();
    return v;
  };
  const saved = () => h.sw.evaluate(async () => (await chrome.storage.local.get({ submit: true })).submit);

  assert.equal(await page.locator('#submit').isChecked(), true);
  await page.locator('#submit').uncheck();
  assert.equal(await saved(), false);
  assert.equal(await promptChecked(), false);

  // the prompt's own default (checked in the HTML) differs from the saved value, so this proves the setting is read
  await page.locator('#submit').check();
  assert.equal(await saved(), true);
  assert.equal(await promptChecked(), true);

  await h.sw.evaluate(() => chrome.storage.local.set({ submit: false }));
  await page.reload();
  assert.equal(await page.locator('#submit').isChecked(), false, 'options reads the saved value');
  await page.locator('#submit').check();
  assert.equal(await promptChecked(), true);
});

test('Name chart objects: on by default, saved when changed, and read back on reload', async () => {
  const box = page.locator('#scene');
  const saved = () => h.sw.evaluate(async () => (await chrome.storage.local.get('sceneAdapters')).sceneAdapters);
  await page.reload();
  assert.equal(
    await page.locator('label:has(#scene)').textContent(),
    ' Name chart objects (reads Chart.js, Konva, lottie-web and D3 data on the page)',
  );
  assert.equal(await box.isChecked(), true);
  await box.uncheck();
  assert.equal(await saved(), false);
  await page.reload();
  assert.equal(await box.isChecked(), false);
  await box.check();
  assert.equal(await saved(), true);
});

test('custom selects render button/selectedcontent and inline SVG option icons', async () => {
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#bridge').textContent.startsWith('Bridge OK'));
  for (const id of ['#agent', '#terminal']) {
    const info = await page.locator(id).evaluate((sel) => ({
      hasSelectedContent: !!sel.querySelector(':scope > button > selectedcontent'),
      options: [...sel.querySelectorAll('option')].map((o) => ({
        value: o.value,
        text: o.textContent,
        hasSvg: !!o.querySelector('svg'),
      })),
    }));
    assert.equal(info.hasSelectedContent, true, `${id} has <button><selectedcontent>`);
    assert.ok(info.options.length >= 2, `${id} lists Automatic plus detected entries`);
    assert.deepEqual(info.options[0], { value: '', text: 'Automatic', hasSvg: true });
    for (const opt of info.options) {
      assert.equal(opt.hasSvg, true, `${id} option "${opt.text}" has an inline SVG icon`);
    }
  }
});

test('recheck bridge button re-pings the native host and updates status indicator', async () => {
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#bridge').textContent.startsWith('Bridge OK'));
  assert.equal(await page.locator('#bridge-dot').getAttribute('data-state'), 'ok');
  await page.evaluate(() => {
    const orig = chrome.runtime.sendMessage.bind(chrome.runtime);
    window.pingCount = 0;
    chrome.runtime.sendMessage = (msg, ...rest) => {
      if (msg?.type === 'ping') window.pingCount++;
      return orig(msg, ...rest);
    };
  });
  await page.locator('#recheck-bridge').click();
  await page.waitForFunction(
    () =>
      window.pingCount >= 1 &&
      !document.querySelector('#recheck-bridge').disabled &&
      document.querySelector('#bridge').textContent.startsWith('Bridge OK'),
  );
  assert.equal(await page.evaluate(() => window.pingCount), 1);
  assert.equal(await statusText(), 'Bridge OK (v0.1.0), rex found, claude found');
  assert.equal(await page.locator('#bridge-dot').getAttribute('data-state'), 'ok');
});
