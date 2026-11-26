// Render extension/icons/icon-<size>.png from the SVG sources. Run with `just icons`.
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';

const dir = new URL('../extension/icons/', import.meta.url);
const browser = await chromium.launch();
try {
  for (const s of [16, 32, 48, 128]) {
    const svg = readFileSync(new URL(s === 16 ? 'icon-16.svg' : 'icon.svg', dir));
    const page = await browser.newPage({ viewport: { width: s, height: s }, deviceScaleFactor: 1 });
    await page.setContent(
      `<body style="margin:0"><img src="data:image/svg+xml;base64,${svg.toString('base64')}" width=${s} height=${s}>`,
    );
    await page.screenshot({ path: new URL(`icon-${s}.png`, dir).pathname, omitBackground: true });
    await page.close();
  }
} finally {
  await browser.close();
}
