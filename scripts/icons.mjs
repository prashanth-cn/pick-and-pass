// Render extension/icons/icon-<size>.png and mod/.claude-plugin/icon.png from the SVG sources. Run with `just icons`.
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';

const dir = new URL('../extension/icons/', import.meta.url);
const modIcon = new URL('../mod/.claude-plugin/icon.png', import.meta.url);
const targets = [
  ...[16, 32, 48, 128].map((s) => ({ size: s, out: new URL(`icon-${s}.png`, dir).pathname })),
  { size: 512, out: modIcon.pathname },
];
const browser = await chromium.launch();
try {
  for (const { size: s, out } of targets) {
    const svg = readFileSync(new URL(s === 16 ? 'icon-16.svg' : 'icon.svg', dir));
    const page = await browser.newPage({ viewport: { width: s, height: s }, deviceScaleFactor: 1 });
    await page.setContent(
      `<body style="margin:0"><img src="data:image/svg+xml;base64,${svg.toString('base64')}" width=${s} height=${s}>`,
    );
    await page.screenshot({ path: out, omitBackground: true });
    await page.close();
  }
} finally {
  await browser.close();
}
