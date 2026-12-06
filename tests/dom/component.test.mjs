import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { withPage } from './harness.mjs';

const COMP_JS = readFileSync(new URL('../../extension/component-main.js', import.meta.url), 'utf8');
const { cleanComponent } = createRequire(import.meta.url)('../../extension/lib/component.js');

const HTML = `<!doctype html><html><body style="margin:0">
  <div id="root">
    <section id="card"><button id="buy">Buy now</button></section>
    <div id="shadow-host"></div>
    <astro-island id="isl" component-url="/_astro/Hero.tsx" component-export="HeroBanner"><span id="astro-btn">Hi</span></astro-island>
  </div>
</body></html>`;

const inspect = (setup, selector = '#buy', frameSelectors = null, at = null) =>
  withPage(HTML, async (page) => {
    await page.addScriptTag({ content: COMP_JS });
    await page.evaluate(setup);
    return page.evaluate(([s, f, a]) => p2cComponent(s, f, a), [selector, frameSelectors, at]);
  });

test('comp-dom-a: React 18 fiber owner chain, _debugSource, memo/forwardRef unwrapping, and safe props', async () => {
  const raw = await inspect(() => {
    function App() {}
    function BillingSection() {}
    function PricingCard() {}
    const MemoCard = { $$typeof: Symbol.for('react.memo'), type: PricingCard };
    const appFiber = {
      type: App,
      _debugSource: { fileName: 'src/App.tsx', lineNumber: 12, columnNumber: 4 },
      return: null,
    };
    const billingFiber = {
      type: BillingSection,
      _debugSource: { fileName: 'src/pages/Billing.tsx', lineNumber: 88 },
      _debugOwner: appFiber,
      return: appFiber,
    };
    const cardFiber = {
      type: MemoCard,
      _debugSource: { fileName: 'src/components/PricingCard.tsx', lineNumber: 42, columnNumber: 10 },
      _debugOwner: billingFiber,
      return: billingFiber,
      memoizedProps: {
        plan: 'pro',
        annual: true,
        price: 29,
        onClick: () => {},
        items: [1, 2, 3],
        children: { $$typeof: Symbol.for('react.element') },
        apiKey: 'secret-must-skip',
        password: 'nope',
      },
    };
    const btnFiber = {
      type: 'button',
      _debugSource: { fileName: 'src/components/PricingCard.tsx', lineNumber: 45, columnNumber: 6 },
      _debugOwner: cardFiber,
      return: cardFiber,
    };
    document.getElementById('buy').__reactFiber$abc123 = btnFiber;
  });

  assert.deepEqual(cleanComponent(raw), {
    framework: 'react',
    name: 'PricingCard',
    file: 'src/components/PricingCard.tsx',
    line: 42,
    col: 10,
    stack: [
      { name: 'PricingCard', file: 'src/components/PricingCard.tsx', line: 42, col: 10 },
      { name: 'BillingSection', file: 'src/pages/Billing.tsx', line: 88 },
      { name: 'App', file: 'src/App.tsx', line: 12, col: 4 },
    ],
    props: { plan: 'pro', annual: 'true', price: '29', onClick: '[Function]', items: '[Array(3)]' },
  });
});

test('comp-dom-b: React 19 _debugStack parsing skips React internals and normalizes Vite/Next URLs', async () => {
  const raw = await inspect(() => {
    function CheckoutForm() {}
    function Page() {}
    const pageFiber = {
      type: Page,
      _debugStack: {
        stack: [
          'Error',
          '    at jsxDEV (http://localhost:5173/node_modules/react/jsx-dev-runtime.js:10:5)',
          '    at Page (http://localhost:5173/src/app/checkout/page.tsx?t=170000:25:7)',
        ].join('\n'),
      },
      return: null,
    };
    const formFiber = {
      type: CheckoutForm,
      _debugStack: {
        stack: [
          'Error',
          '    at react-dom.development.js:1234:12',
          '    at CheckoutForm (webpack-internal:///(app-pages-browser)/./src/components/CheckoutForm.tsx:64:14)',
        ].join('\n'),
      },
      _debugOwner: pageFiber,
      return: pageFiber,
    };
    document.getElementById('buy').__reactFiber$r19 = { type: 'button', _debugOwner: formFiber, return: formFiber };
  });

  assert.deepEqual(cleanComponent(raw), {
    framework: 'react',
    name: 'CheckoutForm',
    file: 'src/components/CheckoutForm.tsx',
    line: 64,
    col: 14,
    stack: [
      { name: 'CheckoutForm', file: 'src/components/CheckoutForm.tsx', line: 64, col: 14 },
      { name: 'Page', file: 'src/app/checkout/page.tsx', line: 25, col: 7 },
    ],
  });
});

test('comp-dom-c: Vue 3 __vueParentComponent chain, __file, and props', async () => {
  const raw = await inspect(() => {
    const root = { type: { name: 'App', __file: 'src/App.vue' }, parent: null };
    const card = {
      type: { __name: 'OrderCard', __file: 'src/components/OrderCard.vue' },
      parent: root,
      props: { status: 'open', count: 3, authToken: 'secret' },
    };
    document.getElementById('card').__vueParentComponent = card;
  });

  assert.deepEqual(cleanComponent(raw), {
    framework: 'vue',
    name: 'OrderCard',
    file: 'src/components/OrderCard.vue',
    stack: [
      { name: 'OrderCard', file: 'src/components/OrderCard.vue' },
      { name: 'App', file: 'src/App.vue' },
    ],
    props: { status: 'open', count: '3' },
  });
});

test('comp-dom-d: Svelte __svelte_meta converts 0-based line/char to 1-based editor coordinates', async () => {
  const raw = await inspect(() => {
    document.getElementById('card').__svelte_meta = {
      loc: { file: 'src/routes/+page.svelte', line: 9, char: 2 },
    };
    document.getElementById('buy').__svelte_meta = {
      loc: { file: 'src/lib/BuyButton.svelte', line: 0, char: 4 },
    };
  });

  assert.deepEqual(cleanComponent(raw), {
    framework: 'svelte',
    name: 'BuyButton',
    file: 'src/lib/BuyButton.svelte',
    line: 1,
    col: 5,
    stack: [
      { name: 'BuyButton', file: 'src/lib/BuyButton.svelte', line: 1, col: 5 },
      { name: '+page', file: 'src/routes/+page.svelte', line: 10, col: 3 },
    ],
  });
});

test('comp-dom-e: Angular ng.getComponent and Astro astro-island', async () => {
  const ngRes = await inspect(() => {
    class BuyButtonComponent {}
    class CardComponent {}
    const buyInst = new BuyButtonComponent();
    const cardInst = new CardComponent();
    window.ng = {
      getComponent: (node) => (node.id === 'buy' ? buyInst : node.id === 'card' ? cardInst : null),
    };
  });
  assert.deepEqual(cleanComponent(ngRes), {
    framework: 'angular',
    name: 'BuyButtonComponent',
    stack: [{ name: 'BuyButtonComponent' }, { name: 'CardComponent' }],
  });

  const astroRes = await inspect(() => {}, '#astro-btn');
  assert.deepEqual(cleanComponent(astroRes), {
    framework: 'astro',
    name: 'HeroBanner',
    file: '/_astro/Hero.tsx',
  });
});

test('comp-dom-f: resolves elements inside open Shadow DOM (>>>) and same-origin iframes', async () => {
  const shadowRes = await inspect(() => {
    const host = document.getElementById('shadow-host');
    const sr = host.attachShadow({ mode: 'open' });
    const btn = document.createElement('button');
    btn.id = 'inner';
    sr.append(btn);
    function ShadowBtn() {}
    btn.__reactFiber$sh = {
      type: 'button',
      _debugOwner: { type: ShadowBtn, _debugSource: { fileName: 'src/ShadowBtn.tsx', lineNumber: 7 } },
    };
  }, '#shadow-host >>> #inner');
  assert.deepEqual(cleanComponent(shadowRes), {
    framework: 'react',
    name: 'ShadowBtn',
    file: 'src/ShadowBtn.tsx',
    line: 7,
  });

  const frameRes = await withPage(HTML, async (page) => {
    await page.addScriptTag({ content: COMP_JS });
    await page.evaluate(() => {
      const iframe = document.createElement('iframe');
      iframe.id = 'same-frame';
      document.body.append(iframe);
      const doc = iframe.contentDocument;
      doc.body.innerHTML = '<button id="fbtn">Inside</button>';
      function FrameWidget() {}
      doc.getElementById('fbtn').__reactFiber$fr = {
        type: 'button',
        _debugOwner: { type: FrameWidget, _debugSource: { fileName: 'src/FrameWidget.tsx', lineNumber: 21 } },
      };
    });
    return page.evaluate(() => p2cComponent('#fbtn', ['#same-frame'], null));
  });
  assert.deepEqual(cleanComponent(frameRes), {
    framework: 'react',
    name: 'FrameWidget',
    file: 'src/FrameWidget.tsx',
    line: 21,
  });
});

test('comp-dom-g: hostile getters, Proxy traps, circular fibers, and no extension APIs in source', async () => {
  const res = await withPage(HTML, async (page) => {
    await page.addScriptTag({ content: COMP_JS });
    await page.evaluate(() => {
      window.trapped = 0;
      const circular = {};
      circular.type = function LoopComp() {};
      circular._debugOwner = circular;
      circular.return = circular;
      Object.defineProperty(circular, '_debugSource', {
        enumerable: true,
        get() {
          window.trapped++;
          throw new Error('getter trap');
        },
      });
      document.getElementById('buy').__reactFiber$evil = circular;
    });
    return {
      out: await page.evaluate(() => p2cComponent('#buy', null, null)),
      trapped: await page.evaluate(() => window.trapped),
      src: await page.evaluate(() => p2cComponent.toString()),
    };
  });
  assert.equal(res.trapped, 0, 'getter trap never executed because own() inspects descriptors');
  assert.deepEqual(cleanComponent(res.out), { framework: 'react', name: 'LoopComp' });
  for (const bad of [/chrome\./, /postMessage/, /addEventListener/, /sendMessage/, /fetch\(/, /dispatchEvent/]) {
    assert.ok(!bad.test(res.src), String(bad));
  }
});
