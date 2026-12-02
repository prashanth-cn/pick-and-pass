// The Claude desktop target (macOS only): copy the message to the clipboard and bring Claude desktop to the front,
// or open a new Claude desktop session with the prompt filled in via claude://code/new?q=...
import { existsSync } from 'node:fs';
import { stripControl } from '../message.mjs';
import { copyText } from './clipboard.mjs';

export const BUNDLE_ID = 'com.anthropic.claudefordesktop';
const LINK_MAX = 2000;

function linkUrl(text) {
  const s = stripControl(text).slice(0, LINK_MAX);
  const cut =
    s.length === LINK_MAX && s.charCodeAt(LINK_MAX - 1) >= 0xd800 && s.charCodeAt(LINK_MAX - 1) <= 0xdbff
      ? s.slice(0, LINK_MAX - 1)
      : s;
  return `claude://code/new?q=${encodeURIComponent(cut.toWellFormed())}`;
}

export function available(ctx) {
  return (ctx.platform ?? process.platform) === 'darwin' && existsSync(ctx.config.desktopApp);
}

export async function send(ctx, target, { text, dir }) {
  const { bins } = ctx.config;
  if (target?.mode === 'link') {
    const open = await ctx.run(bins.open, [linkUrl(text)]);
    if (open.code !== 0) throw new Error('Claude desktop did not open. Is it installed?');
    return { detail: 'Opened a new Claude desktop session with the prompt filled in. Press Enter there to send.' };
  }
  await copyText(ctx, { text, dir });
  const open = await ctx.run(bins.open, ['-b', BUNDLE_ID]);
  if (open.code !== 0) throw new Error('Claude desktop did not open. Is it installed?');
  return { detail: 'Copied. Paste in Claude with Cmd+V' };
}
