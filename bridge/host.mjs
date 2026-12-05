import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { agentList, detectAgents } from './agent-list.mjs';
import { binUsable, claudeUsable } from './claude-bin.mjs';
import { loadConfig, VERSION } from './config.mjs';
import { PICK_FOLDER_TIMEOUT_MS, pickFolder } from './folder-picker.mjs';
import { sweepLaunches } from './launch-file.mjs';
import { log } from './log.mjs';
import { buildMessage } from './message.mjs';
import { readOne, writeOne } from './protocol.mjs';
import { run, spawnDetached } from './run.mjs';
import { addAttachment, discard, loadPick, pickDir, removeAttachment, stage, sweep, touch } from './store.mjs';
import { listTargets, sendTo } from './targets/index.mjs';
import { sweepMod } from './targets/mod.mjs';
import { detectTerminals, terminalList } from './targets/terminals.mjs';
import { KINDS, OPS, validateRequest } from './validate.mjs';

// L6: a logged error is a validation message (fixed texts that never echo a value) or one of these classes; a message
// can carry a folder path, a file name, a process name or another program's output.
const ERROR_CLASSES = [
  [/^Folder not found: /, 'folder not found'],
  [/^rex not found$/, 'rex not found'],
  [/^rex \S+ failed: /, 'rex failed'],
  [/^rex \S+ returned text that is not JSON$/, 'rex output is not JSON'],
  [/^herdr not found$/, 'herdr not found'],
  [/^herdr \S+ failed: /, 'herdr failed'],
  [/^herdr \S+ returned text that is not JSON$/, 'herdr output is not JSON'],
  [/^That Herdr terminal id is not valid\.$/, 'herdr id invalid'],
  [/^That Herdr terminal is no longer running /, 'herdr not running agent'],
  [/^The agent in that Herdr terminal is waiting /, 'herdr blocked'],
  [/ is not available on this computer\.$/, 'terminal not available'],
  [/^Could not open the folder picker\.$/, 'folder picker failed'],
  [/^No folder picker found /, 'folder picker missing'],
  [/^Folder picker is not supported /, 'folder picker unsupported'],
  [/^Could not open /, 'terminal did not open'],
  [/ did not start (?:Claude|Codex|Antigravity) within \d+ s/, 'terminal did not start claude'],
  [/^macOS did not allow your browser to control /, 'automation not allowed'],
  [/^Cannot start a terminal: /, 'unsafe bridge path'],
  [/ could not run: timed out$/, 'a program timed out'],
  [/ could not run: /, 'a program could not run'],
  [/^That pane is no longer running Claude Code/, 'pane not running Claude'],
  [/^Claude in that pane is waiting for your answer/, 'pane blocked'],
  [/^That pane is not accepting pastes right now\.$/, 'pane refuses pastes'],
  [/^Another send to that pane is still running\./, 'pane busy'],
  [/^Rex did not answer in time/, 'rex timed out'],
  [/^That pane id is not valid\.$/, 'pane id invalid'],
  [/^Could not copy to the clipboard: /, 'clipboard copy failed'],
  [/^Claude desktop did not open\./, 'desktop did not open'],
  [/^Claude Code refused the message: /, 'mod refused'],
  [/^That Claude Code session did not confirm /, 'mod did not confirm'],
  [/^That Claude Code session is no longer running /, 'mod not running'],
  [/^claude not found$/, 'claude not found'],
  [/^(?:codex|agy) not found$/, 'agent not found'],
  [/^This pick no longer exists\.$/, 'pick not found'],
  [/^ENOENT\b/, 'file not found'],
];
export function logError(op, message) {
  if (op === 'attach' || op === 'detach') return `${op} refused`;
  const m = String(message);
  return ERROR_CLASSES.find(([re]) => re.test(m))?.[1] ?? `${op} failed`;
}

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
        terminals: [
          ...(existsSync(config.bins.rex) ? [{ id: 'rex', name: 'Rex' }] : []),
          ...(binUsable(config.bins.herdr) ? [{ id: 'herdr', name: 'Herdr' }] : []),
          ...terminalList(await detectTerminals(ctx)),
        ],
        agents: agentList(detectAgents(config.bins)),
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
      const out = await sendTo(ctx, req.target, { text, pick, dir, pickId: req.pickId, submit: req.submit });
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
    case 'pick-folder':
      return { ok: true, ...(await pickFolder(ctx)) };
  }
}

// Never throws: any error becomes {ok:false, error}.
// The extension gives up on a send after 35 s; the host answers (or stops pasting) well before.
export const HOST_DEADLINE_MS = 25000;
export async function handle(req, ctx) {
  const t0 = Date.now();
  const budget = req?.op === 'pick-folder' ? PICK_FOLDER_TIMEOUT_MS : HOST_DEADLINE_MS;
  ctx = { ...ctx, deadline: ctx.deadline ?? t0 + budget };
  let reply;
  let invalid = false;
  try {
    try {
      validateRequest(req);
    } catch (err) {
      invalid = true;
      throw err;
    }
    try {
      sweep(ctx.config.home, req.retentionDays ?? ctx.config.retentionDays, ctx.now());
    } catch {}
    try {
      sweepMod(ctx.config.home, ctx.now());
    } catch {}
    try {
      sweepLaunches(ctx.config.home, ctx.now().getTime());
    } catch {}
    reply = await dispatch(req, ctx);
  } catch (err) {
    reply = { ok: false, error: err.message };
  }
  try {
    const fields = {
      t: ctx.now().toISOString(),
      op: OPS.includes(req?.op) ? req.op : '?',
      ms: Date.now() - t0,
      ok: reply.ok,
    };
    if (KINDS.includes(req?.target?.kind)) fields.kind = req.target.kind;
    if (req?.op === 'stage' && typeof req.pick?.url === 'string') {
      try {
        fields.origin = new URL(req.pick.url).origin;
      } catch {}
    }
    // L6: a validation message as is; any other error as a fixed class.
    if (!reply.ok) fields.error = invalid ? String(reply.error).slice(0, 300) : logError(fields.op, reply.error);
    ctx.log(ctx.config.home, fields);
  } catch {}
  return reply;
}

export async function main() {
  const config = loadConfig();
  const ctx = { config, run, spawnDetached, log, now: () => new Date() };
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
