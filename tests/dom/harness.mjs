import { chromium } from 'playwright';

// Opens `html` in a fresh Chromium page and passes the page to fn; always closes the browser.
export async function withPage(html, fn) {
  const browser = await chromium.launch({ channel: 'chromium', headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(html);
    return await fn(page);
  } finally {
    await browser.close();
  }
}
