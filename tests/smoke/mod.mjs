// Owner or main session only; builders never run this. Sends a test line to a live Claude Code session
// that runs the pick-to-claude mod: node tests/smoke/mod.mjs [--id <uuid>]
import { join } from 'node:path';
import { APP_DIR, loadConfig } from '../../bridge/config.mjs';
import { list, send } from '../../bridge/targets/mod.mjs';

const ctx = { config: loadConfig(process.env, join(APP_DIR, 'bridge')), now: () => new Date() };
const at = process.argv.indexOf('--id');
const want = at > 0 ? process.argv[at + 1] : undefined;
const { mods } = list(ctx);
const target = want ? mods.find((m) => m.modId === want) : mods[0];
if (!target) {
  console.log(
    want
      ? `No Claude Code session with the pick-to-claude mod has the id ${want}.`
      : 'No Claude Code session with the pick-to-claude mod is running.',
  );
  process.exit(1);
}
const r = await send(ctx, target, { text: 'pick-to-claude smoke: reply with the word pong.', submit: true });
console.log(r.detail);
