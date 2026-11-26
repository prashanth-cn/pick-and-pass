import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { withPage } from './harness.mjs';

const SELECTOR_JS = readFileSync(new URL('../../extension/lib/selector.js', import.meta.url), 'utf8');

const HTML = `<!doctype html><html><body>
  <header id="top"><h1>Title</h1></header>
  <main>
    <section id="x-83920"><p>generated id</p></section>
    <button data-testid="buy" class="css-1x2y3z Btn__a1b2c primary">Buy</button>
    <input name="email" />
    <button aria-label="Close dialog">x</button>
    <ul class="list">
      <li>one</li><li>two</li><li>three</li>
    </ul>
    <div class="css-1x2y3z"><span>a</span></div>
    <div class="css-1x2y3z"><span>b</span></div>
    <div id="dup">1</div><div id="dup">2</div>
  </main>
</body></html>`;

const run = (fn, ...args) =>
  withPage(HTML, async (page) => {
    await page.addScriptTag({ content: SELECTOR_JS });
    return page.evaluate(fn, ...args);
  });

test('a unique id is used as is', async () => {
  assert.equal(await run(() => P2C.cssSelector(document.querySelector('#top'))), '#top');
});

test('a generated id is skipped', async () => {
  const sel = await run(() => P2C.cssSelector(document.querySelector('section')));
  assert.ok(!sel.includes('x-83920'), sel);
});

test('data-testid is preferred, hashed classes are skipped', async () => {
  const sel = await run(() => P2C.cssSelector(document.querySelector('.primary')));
  assert.equal(sel, '[data-testid="buy"]');
});

test('name and aria-label attributes are used', async () => {
  assert.equal(await run(() => P2C.cssSelector(document.querySelector('input'))), 'input[name="email"]');
  assert.equal(
    await run(() => P2C.cssSelector(document.querySelector('[aria-label]'))),
    '[aria-label="Close\\ dialog"]',
  );
});

test('repeated li siblings get :nth-of-type', async () => {
  const sel = await run(() => P2C.cssSelector(document.querySelectorAll('li')[1]));
  assert.match(sel, /li:nth-of-type\(2\)$/);
});

test('hashed classes never appear in a path selector', async () => {
  const sel = await run(() => P2C.cssSelector(document.querySelectorAll('.css-1x2y3z > span')[1]));
  assert.ok(!sel.includes('css-1x2y3z') && !sel.includes('Btn__'), sel);
});

test('stable() rejects generated-looking values', async () => {
  const r = await run(() =>
    ['x-83920', 'css-abc', 'Btn__a1b2c', 'a:b', 'x'.repeat(41), 'hero', 'card-2'].map(P2C.stable),
  );
  assert.deepEqual(r, [false, false, false, false, false, true, true]);
});

test('round trip: every element under body resolves back to itself', async () => {
  const bad = await run(() => {
    const out = [];
    for (const el of document.body.querySelectorAll('*')) {
      const sel = P2C.cssSelector(el);
      if (P2C.resolveSelector(sel) !== el) out.push(`${el.localName}: ${sel}`);
    }
    return out;
  });
  assert.deepEqual(bad, []);
});

test('resolveSelector returns null for no match or a bad selector', async () => {
  assert.equal(await run(() => P2C.resolveSelector('#nope')), null);
  assert.equal(await run(() => P2C.resolveSelector('div[')), null);
});

const SHADOW_HTML = `<!doctype html><html><body>
  <div id="widget"></div>
  <div class="host plain"></div>
  <div class="host plain"></div>
</body></html>`;

// An open shadow root in #widget holding two buttons and a nested host with its own open root; the two .host divs
// get roots with identical content, so a path inside a root alone does not tell them apart.
const buildShadow = () => {
  const widget = document.querySelector('#widget').attachShadow({ mode: 'open' });
  widget.innerHTML = '<button class="inner">a</button><button class="inner">b</button><div id="nest"></div>';
  widget.querySelector('#nest').attachShadow({ mode: 'open' }).innerHTML = '<p><b>deep</b></p><p><i>deeper</i></p>';
  for (const h of document.querySelectorAll('.host')) h.attachShadow({ mode: 'open' }).innerHTML = '<span>x</span>';
};

const runShadow = (fn, ...args) =>
  withPage(SHADOW_HTML, async (page) => {
    await page.addScriptTag({ content: SELECTOR_JS });
    await page.evaluate(buildShadow);
    return page.evaluate(fn, ...args);
  });

test('an element in an open shadow root gets host >>> path and resolves back', async () => {
  const r = await runShadow(() => {
    const inner = document.querySelector('#widget').shadowRoot.querySelectorAll('button')[1];
    const sel = P2C.cssSelector(inner);
    return { sel, ok: P2C.resolveSelector(sel) === inner };
  });
  assert.match(r.sel, /^#widget >>> button\.inner:nth-of-type\(2\)$/);
  assert.ok(r.ok);
});

test('nested shadow roots chain one >>> per root', async () => {
  const r = await runShadow(() => {
    const deep = document.querySelector('#widget').shadowRoot.querySelector('#nest').shadowRoot.querySelector('i');
    const sel = P2C.cssSelector(deep);
    return { sel, ok: P2C.resolveSelector(sel) === deep };
  });
  assert.equal(r.sel.split(' >>> ').length, 3, r.sel);
  assert.ok(r.sel.startsWith('#widget >>> #nest >>> '), r.sel);
  assert.ok(r.ok);
});

test('round trip: every element in every open shadow root resolves back to itself', async () => {
  const bad = await runShadow(() => {
    const out = [];
    const walk = (root) => {
      for (const el of root.querySelectorAll('*')) {
        const sel = P2C.cssSelector(el);
        if (P2C.resolveSelector(sel) !== el) out.push(`${el.localName}: ${sel}`);
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(document);
    return out;
  });
  assert.deepEqual(bad, []);
});

test('hosts with identical shadow content get different selectors', async () => {
  const sels = await runShadow(() =>
    [...document.querySelectorAll('.host')].map((h) => P2C.cssSelector(h.shadowRoot.firstChild)),
  );
  assert.equal(new Set(sels).size, 2, sels.join(' | '));
});

test('resolveSelector returns null when a host has no open shadow root or the part is bad', async () => {
  const r = await runShadow(() => [
    P2C.resolveSelector('#nope >>> button'),
    P2C.resolveSelector('.plain:first-child >>> span >>> b'),
    P2C.resolveSelector('#widget >>> button >>> b'),
    P2C.resolveSelector('#widget >>> div['),
  ]);
  assert.deepEqual(r, [null, null, null, null]);
});
