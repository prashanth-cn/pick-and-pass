import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';

const ROOT = new URL('../fixtures/', import.meta.url).pathname;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.png': 'image/png',
  '.js': 'text/javascript',
  '.css': 'text/css',
};

// Serves tests/fixtures/* on 127.0.0.1 (random port). `headers` are added to every response.
// `slow` maps a request path to {file, delayMs}: that fixture, cacheable and sent after the delay (the page's own
// load and the picker's fetch share one request, so an uncacheable answer would be waited for twice).
export async function startServer({ headers = {}, slow = {} } = {}) {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x').pathname;
      const delayed = slow[url];
      if (delayed) await new Promise((resolve) => setTimeout(resolve, delayed.delayMs));
      const path = delayed?.file ?? (normalize(url).replace(/^\/+/, '') || 'page.html');
      if (path.startsWith('..')) throw new Error('outside');
      const body = await readFile(join(ROOT, path));
      res.writeHead(200, {
        'content-type': TYPES[extname(path)] ?? 'application/octet-stream',
        ...(delayed ? { 'cache-control': 'max-age=60' } : {}),
        ...headers,
      });
      res.end(body);
    } catch {
      res.writeHead(404).end('not found');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
