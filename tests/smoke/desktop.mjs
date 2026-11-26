// Owner only; builders never run this. Copies a test message to the clipboard and brings Claude desktop to the
// front: node tests/smoke/desktop.mjs, then press Cmd+V in a Claude desktop session.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APP_DIR, loadConfig } from '../../bridge/config.mjs';
import { run } from '../../bridge/run.mjs';
import { available, send } from '../../bridge/targets/desktop.mjs';

const ctx = { config: loadConfig(process.env, join(APP_DIR, 'bridge')), run };
if (!available(ctx)) {
  console.log(`Claude desktop not found at ${ctx.config.desktopApp}.`);
  process.exit(1);
}
const dir = mkdtempSync(join(tmpdir(), 'p2c-smoke-'));
const r = await send(ctx, { kind: 'desktop' }, { text: 'pick-to-claude smoke: reply with the word pong.', dir });
console.log(r.detail);
