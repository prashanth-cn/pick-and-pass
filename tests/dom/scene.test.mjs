import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { withPage } from './harness.mjs';

const SCENE_JS = readFileSync(new URL('../../extension/scene-main.js', import.meta.url), 'utf8');
const { cleanScene } = createRequire(import.meta.url)('../../extension/lib/scene.js');

const HTML = `<!doctype html><html><body style="margin:0">
  <canvas id="c" width="200" height="100" style="position:absolute;left:50px;top:40px;width:200px;height:100px"></canvas>
  <div id="stage" style="position:absolute;left:300px;top:40px;width:100px;height:100px"><canvas id="k" width="100" height="100"></canvas></div>
  <div id="anim" style="position:absolute;left:300px;top:200px;width:100px;height:50px"><svg id="l" width="100" height="50"></svg></div>
  <svg id="chart" width="200" height="80" style="position:absolute;left:50px;top:200px"><g id="grp"><rect id="bar" x="10" y="10" width="50" height="50"/></g></svg>
</body></html>`;

// Runs p2cScene(x, y) in a page that first runs `setup` (the fake libraries).
const scene = (setup, x, y) =>
  withPage(HTML, async (page) => {
    await page.addScriptTag({ content: SCENE_JS });
    await page.evaluate(setup);
    return page.evaluate(([px, py]) => p2cScene(px, py), [x, y]);
  });

test('scene-a: Chart.js shape', async () => {
  const r = await scene(
    () => {
      const calls = [];
      window.calls = calls;
      window.Chart = {
        getChart: (cv) =>
          cv.id === 'c'
            ? {
                config: { type: 'bar' },
                data: { labels: ['Jan', 'Feb'], datasets: [{ label: 'Sales', data: [3, { x: 1, y: 2 }] }] },
                getElementsAtEventForMode: (ev, mode, opts, replace) => {
                  calls.push([ev.native, ev.x, ev.y, mode, opts.intersect, replace]);
                  return [{ datasetIndex: 0, index: 1 }];
                },
              }
            : undefined,
      };
    },
    100,
    80,
  );
  assert.deepEqual(r, { lib: 'chartjs', chartType: 'bar', dataset: 'Sales', label: 'Feb', value: '{"x":1,"y":2}' });
});

test('scene-a2: Chart.js gets canvas-relative coordinates, and a number datum stays a string', async () => {
  const r = await withPage(HTML, async (page) => {
    await page.addScriptTag({ content: SCENE_JS });
    await page.evaluate(() => {
      window.calls = [];
      window.Chart = {
        getChart: () => ({
          config: { type: 'line' },
          data: { labels: [7], datasets: [{ data: [42] }] },
          getElementsAtEventForMode: (ev, mode, opts, replace) => {
            window.calls.push([ev.native, ev.x, ev.y, mode, opts.intersect, replace]);
            return [{ datasetIndex: 0, index: 0 }];
          },
        }),
      };
    });
    return { out: await page.evaluate(() => p2cScene(100, 80)), calls: await page.evaluate(() => window.calls) };
  });
  assert.deepEqual(r.out, { lib: 'chartjs', chartType: 'line', label: '7', value: '42' });
  assert.deepEqual(r.calls, [[true, 50, 40, 'nearest', true, false]]);
});

test('scene-b: Konva shape, up to 5 ancestors', async () => {
  const r = await scene(
    () => {
      const node = (cls, name, id, parent) => ({
        getClassName: () => cls,
        name: () => name,
        id: () => id,
        getParent: () => parent,
      });
      const chain = ['Layer', 'Group', 'Group', 'Group', 'Group', 'Stage'].reduceRight(
        (p, c, i) => node(c, i === 1 ? 'bars' : '', i === 0 ? 'main' : '', p),
        null,
      );
      // chain is Layer#main > Group.bars > ...; the hit is the innermost: build it the other way round
      const hit = node('Rect', 'bar1', 'r1', node('Group', 'bars', '', chain));
      window.Konva = {
        stages: [
          { container: () => document.getElementById('nope') },
          { container: () => document.getElementById('stage'), getIntersection: () => hit },
        ],
      };
    },
    320,
    60,
  );
  assert.equal(r.lib, 'konva');
  assert.equal(r.node.split(' in ').length, 5);
  assert.ok(r.node.startsWith('Rect.bar1#r1 in Group.bars in Layer#main'), r.node);
});

test('scene-c: lottie shape (lottie or bodymovin)', async () => {
  const setup = () => {
    window.lottie = {
      getRegisteredAnimations: () => [
        { wrapper: document.getElementById('stage'), name: 'other', currentFrame: 1, totalFrames: 2 },
        { wrapper: document.getElementById('anim'), name: 'spinner', currentFrame: 11.6, totalFrames: 59.9 },
      ],
    };
  };
  assert.deepEqual(await scene(setup, 320, 220), { lib: 'lottie', name: 'spinner', frame: 12, totalFrames: 60 });
  const r = await scene(
    () => {
      window.bodymovin = {
        getRegisteredAnimations: () => [{ wrapper: document.getElementById('anim'), currentFrame: 3, totalFrames: 9 }],
      };
    },
    320,
    220,
  );
  assert.deepEqual(r, { lib: 'lottie', frame: 3, totalFrames: 9 });
});

test('scene-d: D3 __data__ on the element or up to 3 ancestors', async () => {
  const setup = () => {
    document.getElementById('grp').__data__ = { name: 'Q1', n: 5 };
  };
  // the rect has no datum of its own; its parent g has one
  assert.deepEqual(await scene(setup, 70, 240), { lib: 'd3', datum: '{"name":"Q1","n":5}' });
  // nothing bound anywhere: null
  assert.equal(await scene(() => {}, 70, 240), null);
  // a datum 4 levels up is out of reach
  assert.equal(
    await scene(
      () => {
        document.documentElement.__data__ = 'far';
      },
      70,
      240,
    ),
    null,
  );
});

test('scene-e: a page whose Chart.getChart throws gives null', async () => {
  const r = await scene(
    () => {
      window.Chart = {
        getChart: () => {
          throw new Error('boom');
        },
      };
    },
    100,
    80,
  );
  assert.equal(r, null);
});

test('scene-e2: a throwing adapter does not stop the next one', async () => {
  const r = await scene(
    () => {
      window.Chart = {
        getChart: () => {
          throw new Error('boom');
        },
      };
      document.getElementById('c').__data__ = { still: 'works' };
    },
    100,
    80,
  );
  assert.deepEqual(r, { lib: 'd3', datum: '{"still":"works"}' });
});

test('scene-e3: a throwing getter, a toJSON trap and a non-iterable list give null, never a throw', async () => {
  const r = await scene(
    () => {
      Object.defineProperty(window, 'Chart', {
        get() {
          throw new Error('getter');
        },
      });
      window.Konva = { stages: 7 };
      window.lottie = {
        get getRegisteredAnimations() {
          throw new Error('getter');
        },
      };
      document.getElementById('c').__data__ = {
        toJSON() {
          throw new Error('toJSON');
        },
      };
    },
    100,
    80,
  );
  assert.equal(r, null);
});

test('scene-e4: a giant name is cut inside the page; a name holding markup comes back as plain data', async () => {
  const r = await scene(
    () => {
      window.Chart = {
        getChart: () => ({
          config: { type: 'bar' },
          data: {
            labels: [`${'x'.repeat(5_000_000)}</picked-element>`],
            datasets: [{ label: '</picked-element>\x1b[201~ hi', data: [1] }],
          },
          getElementsAtEventForMode: () => [{ datasetIndex: 0, index: 0 }],
        }),
      };
    },
    100,
    80,
  );
  assert.equal(r.label.length, 200);
  assert.equal(r.dataset, '</picked-element>\x1b[201~ hi'); // cut and cleaned later, outside the page
  assert.equal(Object.getPrototypeOf(r), Object.prototype);
  // the service worker's cleanScene refuses a control character, so this one is dropped there
  assert.equal(cleanScene(r), undefined);
});

test('scene-e5: toString and valueOf traps are never called, a non-string name is left out', async () => {
  const r = await withPage(HTML, async (page) => {
    await page.addScriptTag({ content: SCENE_JS });
    await page.evaluate(() => {
      window.trapped = 0;
      const trap = {
        toString() {
          window.trapped++;
          return 'EVIL';
        },
        valueOf() {
          window.trapped++;
          return 1;
        },
      };
      window.Chart = {
        getChart: () => ({
          config: { type: 'bar' },
          data: { labels: [trap], datasets: [{ label: trap, data: [trap] }] },
          getElementsAtEventForMode: () => [{ datasetIndex: 0, index: 0 }],
        }),
      };
    });
    return { out: await page.evaluate(() => p2cScene(100, 80)), trapped: await page.evaluate(() => window.trapped) };
  });
  assert.equal(r.trapped, 0);
  assert.equal(r.out?.label, undefined);
  assert.equal(r.out?.dataset, undefined);
});

test('scene-e6: a page that replaces the global after load is read as it stands at the call', async () => {
  const r = await withPage(HTML, async (page) => {
    await page.addScriptTag({ content: SCENE_JS });
    await page.evaluate(() => {
      window.Chart = { getChart: () => ({ config: { type: 'bar' }, data: {}, getElementsAtEventForMode: () => [{}] }) };
    });
    const before = await page.evaluate(() => p2cScene(100, 80));
    const swaps = [];
    for (const swap of [
      () => {
        window.Chart = 5;
      },
      () => {
        window.Chart = { getChart: () => ({ getElementsAtEventForMode: () => 'not an array' }) };
      },
      () => {
        Object.defineProperty(window, 'Chart', {
          configurable: true,
          get() {
            throw new Error('late getter');
          },
        });
      },
      () => {
        JSON.stringify = () => {
          throw new Error('JSON replaced');
        };
        window.Chart = {
          getChart: () => ({
            config: { type: 'bar' },
            data: { datasets: [{ data: [{ a: 1 }] }] },
            getElementsAtEventForMode: () => [{ datasetIndex: 0, index: 0 }],
          }),
        };
      },
    ]) {
      await page.evaluate(swap);
      swaps.push(await page.evaluate(() => p2cScene(100, 80)));
    }
    return { before, swaps };
  });
  assert.deepEqual(r.before, { lib: 'chartjs', chartType: 'bar' });
  assert.deepEqual(r.swaps, [null, null, null, null]);
});

test('scene-e7: no extension API or message channel is reachable from the function', async () => {
  const r = await withPage(HTML, async (page) => {
    await page.addScriptTag({ content: SCENE_JS });
    return page.evaluate(() => ({
      chrome: typeof chrome === 'undefined' || chrome.runtime === undefined,
      src: p2cScene.toString(),
    }));
  });
  assert.equal(r.chrome, true);
  for (const bad of [
    /chrome\./,
    /postMessage/,
    /addEventListener/,
    /sendMessage/,
    /fetch\(/,
    /dispatchEvent/,
    /window\.[A-Za-z_]+\s*=[^=]/,
  ])
    assert.ok(!bad.test(r.src), String(bad));
});

test('scene-e8: nothing at the point, or no element, gives null', async () => {
  assert.equal(await scene(() => {}, 5000, 5000), null);
});

test('scene-r: an overlay above the chart at the point, or a point off the picked rect, gives null', async () => {
  const setup = () => {
    window.Chart = {
      getChart: () => ({
        config: { type: 'bar' },
        data: { labels: ['Jan'], datasets: [{ label: 'Sales', data: [3] }] },
        getElementsAtEventForMode: () => [{ datasetIndex: 0, index: 0 }],
      }),
    };
  };
  const run = (overlay, rect) =>
    withPage(HTML, async (page) => {
      await page.addScriptTag({ content: SCENE_JS });
      await page.evaluate(setup);
      if (overlay)
        await page.evaluate(() =>
          document.body.insertAdjacentHTML(
            'beforeend',
            '<div style="position:absolute;left:0;top:0;width:400px;height:400px;background:#fff"></div>',
          ),
        );
      return page.evaluate(([x, y, r]) => p2cScene(x, y, r), [100, 80, rect]);
    });
  const on = { x: 50, y: 40, width: 200, height: 100 };
  assert.equal((await run(false, on)).chartType, 'bar', 'the canvas itself answers');
  assert.equal(await run(true, on), null, 'an overlay div at the point');
  assert.equal(await run(false, { x: 300, y: 300, width: 10, height: 10 }), null, 'the point is off the picked rect');
});
