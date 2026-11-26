import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { claudeUsable } from './claude-bin.mjs';
import { loadConfig, VERSION } from './config.mjs';
import { log } from './log.mjs';
import { buildMessage } from './message.mjs';
import { readOne, writeOne } from './protocol.mjs';
import { run } from './run.mjs';
import { addAttachment, discard, loadPick, pickDir, removeAttachment, stage, sweep, touch } from './store.mjs';
import { listTargets, sendTo } from './targets/index.mjs';
import { sweepMod } from './targets/mod.mjs';
import { validateRequest } from './validate.mjs';

async function dispatch(req, ctx) {
  const { config } = ctx;
  switch (req.op) {
    case 'ping':
      return {
        ok: true,
        version: VERSION,
        rex: existsSync(config.bins.rex),
        claude: claudeUsable(config.bins.claude),
        home: config.home,
      };
    case 'stage': {
      const { pickId, dir } = stage(config.home, req.pick, ctx.now());
      return { ok: true, pickId, dir };
    }
    case 'targets':
      return { ok: true, ...(await listTargets(ctx)), home: homedir() };
    case 'send': {
      const pick = loadPick(config.home, req.pickId);
      const dir = pickDir(config.home, req.pickId);
      const text = buildMessage({ prompt: req.prompt, ctx: pick, dir });
      const out = await sendTo(ctx, req.target, { text, pick, dir, submit: req.submit });
      touch(config.home, req.pickId, ctx.now());
      return { ok: true, ...out };
    }
    case 'attach':
      return { ok: true, ...addAttachment(config.home, req.pickId, req.name, Buffer.from(req.base64, 'base64')) };
    case 'detach':
      removeAttachment(config.home, req.pickId, req.file);
      return { ok: true };
    case 'discard':
      discard(config.home, req.pickId);
      return { ok: true };
  }
}

// Never throws: any error becomes {ok:false, error}.
export async function handle(req, ctx) {
  const t0 = Date.now();
  let reply;
  try {
    validateRequest(req);
    try {
      sweep(ctx.config.home, req.retentionDays ?? ctx.config.retentionDays, ctx.now());
    } catch {}
    try {
      sweepMod(ctx.config.home, ctx.now());
    } catch {}
    reply = await dispatch(req, ctx);
  } catch (err) {
    reply = { ok: false, error: err.message };
  }
  try {
    const fields = {
      t: ctx.now().toISOString(),
      op: typeof req?.op === 'string' ? req.op.slice(0, 20) : '?',
      ms: Date.now() - t0,
      ok: reply.ok,
    };
    if (req?.target?.kind) fields.kind = String(req.target.kind).slice(0, 20);
    if (req?.op === 'stage' && typeof req.pick?.url === 'string') {
      try {
        fields.origin = new URL(req.pick.url).origin;
      } catch {}
    }
    // attach/detach errors can hold a user-chosen file name (L6): log a fixed text.
    if (!reply.ok)
      fields.error =
        fields.op === 'attach' || fields.op === 'detach' ? `${fields.op} refused` : String(reply.error).slice(0, 300);
    ctx.log(ctx.config.home, fields);
  } catch {}
  return reply;
}

export async function main() {
  const config = loadConfig();
  const ctx = { config, run, log, now: () => new Date() };
  if (!config.extensionIds.some((id) => process.argv[2] === `chrome-extension://${id}/`)) {
    await writeOne(process.stdout, { ok: false, error: 'unknown caller' });
    return;
  }
  let reply;
  try {
    reply = await handle(await readOne(process.stdin), ctx);
  } catch (err) {
    reply = { ok: false, error: err.message };
  }
  try {
    await writeOne(process.stdout, reply);
  } catch (err) {
    await writeOne(process.stdout, { ok: false, error: err.message });
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    () => process.exit(0),
    () => process.exit(1),
  );
}
