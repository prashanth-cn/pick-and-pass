import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { withPage } from './harness.mjs';

const lib = (name) => readFileSync(new URL(`../../extension/lib/${name}`, import.meta.url), 'utf8');
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const HTML = `<!doctype html><html><body>
  <div id="card" onclick="alert(1)" nonce="abc" style="color: rgb(1, 2, 3)">
    <p onmouseover="x()">Hello <b>world</b></p>
    <script>window.secret = 1</script>
    <noscript>no js</noscript>
    <template><i>t</i></template>
    <input id="pw" type="password" value="hunter2" />
    <input id="hid" type="HIDDEN" value="tok" />
    <input id="txt" type="text" value="visible" />
    <link rel="stylesheet" href="x.css" integrity="sha384-abc" />
    <img id="data" src="data:image/png;base64,${PIXEL.repeat(5)}" />
  </div>
  <div id="big"></div>
  <img id="img" src="data:image/png;base64,${PIXEL}" />
  <picture><source srcset="x.webp" /><img id="inpic" src="data:image/png;base64,${PIXEL}" /></picture>
  <div id="bg" style="width:10px;height:10px;background-image:url('data:image/png;base64,${PIXEL}')"></div>
  <div id="plain"></div>
  <svg id="svg" width="10" height="10"><circle r="4" /></svg>
</body></html>`;

const run = (fn, ...args) =>
  withPage(HTML, async (page) => {
    await page.addScriptTag({ content: lib('bytes.js') });
    await page.addScriptTag({ content: lib('capture.js') });
    return page.evaluate(fn, ...args);
  });

test('trimHtml removes scripts, handlers, nonce, integrity and secret values', async () => {
  const html = await run(() => P2C.trimHtml(document.querySelector('#card')));
  assert.ok(!html.includes('window.secret'), 'script');
  assert.ok(!/<script|<noscript|<template/.test(html));
  assert.ok(!/onclick|onmouseover|nonce|integrity/.test(html), html);
  assert.ok(!html.includes('hunter2') && !html.includes('tok'), 'secret values');
  assert.ok(html.includes('value="visible"'));
  assert.ok(html.includes('<b>world</b>'));
});

test('trimHtml leaves the page itself untouched', async () => {
  const kept = await run(() => {
    P2C.trimHtml(document.querySelector('#card'));
    return document.querySelector('#card').hasAttribute('onclick') && !!document.querySelector('script');
  });
  assert.ok(kept);
});

test('trimHtml shortens data: URLs to 100 characters', async () => {
  const src = await run(() => {
    const html = P2C.trimHtml(document.querySelector('#data'));
    return /src="([^"]*)"/.exec(html)[1];
  });
  assert.equal(src.length, 100);
  assert.ok(src.startsWith('data:image/png;base64,'));
});

test('trimHtml shortens data: URLs in srcset, with or without a space after the comma', async () => {
  const html = await run(() => {
    const img = document.createElement('img');
    const d = `data:image/png;base64,${'A'.repeat(300)}`;
    img.setAttribute('srcset', `a.png 1x,${d} 2x, ${d} 3x`);
    return P2C.trimHtml(img);
  });
  assert.ok(html.length < 400, `${html.length}: ${html}`);
  assert.match(html, /a\.png 1x,data:image\/png;base64,A+ 2x, data:image\/png;base64,A+ 3x/);
});

test('trimHtml cuts a 60 KB element with the truncated comment', async () => {
  const html = await run(() => {
    const big = document.querySelector('#big');
    big.textContent = 'x'.repeat(60000);
    return P2C.trimHtml(big);
  });
  const total = '<div id="big">'.length + 60000 + '</div>'.length;
  assert.equal(
    html,
    `${`<div id="big">${'x'.repeat(60000)}</div>`.slice(0, 50000)}<!-- truncated: ${total - 50000} more chars -->`,
  );
  assert.ok(html.length < 60000);
});

test('trimHtml honours a smaller max', async () => {
  const html = await run(() => P2C.trimHtml(document.querySelector('#plain'), 5));
  assert.equal(
    html,
    '<div <!-- truncated: 17 more chars -->'.replace('17', String('<div id="plain"></div>'.length - 5)),
  );
});

test('pickStyles returns exactly the documented keys', async () => {
  const { keys, color } = await run(() => {
    const s = P2C.pickStyles(document.querySelector('#card'));
    return { keys: Object.keys(s), color: s.color };
  });
  assert.deepEqual(
    keys,
    'display position box-sizing width height margin padding border border-radius color background-color background-image font-family font-size font-weight line-height letter-spacing text-align flex-direction justify-content align-items gap grid-template-columns z-index opacity transform box-shadow overflow'.split(
      ' ',
    ),
  );
  assert.ok(keys.length <= 40);
  assert.equal(color, 'rgb(1, 2, 3)');
});

test('pickStyles shortens a data: background', async () => {
  const bg = await run(() => P2C.pickStyles(document.querySelector('#bg'))['background-image']);
  assert.ok(bg.length <= 500);
});

test('imageSource: img, picture, background, inline svg, none', async () => {
  const r = await run(() => {
    const q = (s) => P2C.imageSource(document.querySelector(s));
    return {
      img: q('#img'),
      inpic: q('#inpic'),
      picture: q('picture'),
      bg: q('#bg'),
      svg: q('#svg'),
      none: q('#plain'),
    };
  });
  assert.ok(r.img.url.startsWith('data:image/png;base64,'));
  assert.equal(r.inpic.url, r.img.url);
  assert.equal(r.picture.url, r.img.url);
  assert.ok(r.bg.url.startsWith('data:image/png;base64,'));
  assert.match(r.svg.svg, /^<svg id="svg"[^>]*><circle/);
  assert.equal(r.none, null);
});

test('fetchImage returns mime and base64, or an error and never rejects', async () => {
  const r = await run(
    async (data) => ({
      ok: await P2C.fetchImage(data),
      bad: await P2C.fetchImage('http://127.0.0.1:1/nope.png'),
    }),
    `data:image/png;base64,${PIXEL}`,
  );
  assert.equal(r.ok.mime, 'image/png');
  assert.equal(r.ok.base64, PIXEL);
  assert.equal(r.bad.mime, undefined);
  assert.match(r.bad.error, /blocked/);
});

const SVG_HTML = `<!doctype html><html><body>
  <svg id="chart" width="100" height="50"><g id="g"><rect id="bar" width="10" height="10" /></g></svg>
  <svg width="100" height="50">
    <rect id="labelled" aria-label="March: 42"><title>Ignored</title></rect>
    <rect id="titled"><title>Title text</title><text>inner</text></rect>
    <text id="plain"> Plain text </text>
    <g id="nested"><g><title>Deep title</title></g><text>Direct text</text></g>
    <rect id="padlabel" aria-label="  March: 42  "></rect>
    <rect id="padtitle"><title>  Title text  </title></rect>
    <text id="long">${'x'.repeat(3000)}</text>
  </svg>
</body></html>`;

const runSvg = (fn) =>
  withPage(SVG_HTML, async (page) => {
    await page.addScriptTag({ content: lib('bytes.js') });
    await page.addScriptTag({ content: lib('capture.js') });
    return page.evaluate(fn);
  });

test('svg-a: imageSource of a rect inside an inline svg is the owner svg markup', async () => {
  const r = await runSvg(() => {
    const q = (s) => P2C.imageSource(document.querySelector(s));
    return { bar: q('#bar'), g: q('#g'), svg: q('#chart') };
  });
  assert.match(r.bar.svg, /^<svg id="chart"[^>]*><g id="g"><rect id="bar"/);
  assert.equal(r.g.svg, r.bar.svg);
  assert.equal(r.svg.svg, r.bar.svg);
});

test('svg-b: svgText prefers aria-label, then title, then textContent', async () => {
  const r = await runSvg(() => {
    const q = (s) => P2C.svgText(document.querySelector(s));
    return {
      labelled: q('#labelled'),
      titled: q('#titled'),
      plain: q('#plain'),
      nested: q('#nested'),
      long: q('#long'),
      padlabel: q('#padlabel'),
      padtitle: q('#padtitle'),
    };
  });
  assert.equal(r.labelled, 'March: 42');
  assert.equal(r.titled, 'Title text');
  assert.equal(r.plain, 'Plain text');
  assert.equal(r.nested, 'Deep titleDirect text'); // only a direct <title> child counts; this falls to textContent
  assert.equal(r.long.length, 2000);
  assert.equal(r.padlabel, 'March: 42'); // padding is trimmed on the aria-label and title branches too
  assert.equal(r.padtitle, 'Title text');
});
