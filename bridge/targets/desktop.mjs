// The Claude desktop target (macOS only): copy the message to the clipboard and bring Claude desktop to the front,
// or open a new Claude desktop session with the prompt filled in via claude://code/new?q=...
// For clipboard copy, text goes to a 0600 file in the pick folder and only its path reaches osascript's argv.
import { chmodSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripControl } from '../message.mjs';

const JXA =
  "ObjC.import('AppKit');function run(argv){const t=$.NSString.stringWithContentsOfFileEncodingError(argv[0],$.NSUTF8StringEncoding,null);const pb=$.NSPasteboard.generalPasteboard;pb.clearContents;const it=$.NSPasteboardItem.alloc.init;it.setStringForType(t,$.NSPasteboardTypeString);if(argv.length>1){it.setDataForType($.NSData.dataWithContentsOfFile(argv[1]),$.NSPasteboardTypePNG)}pb.writeObjects($.NSArray.arrayWithObject(it));return 'ok'}";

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
  const file = join(dir, 'message.txt');
  rmSync(file, { force: true }); // a planted symlink is removed, never followed
  writeFileSync(file, text, { mode: 0o600, flag: 'wx' });
  try {
    chmodSync(file, 0o600);
    const copy = await ctx.run(bins.osascript, ['-l', 'JavaScript', '-e', JXA, file]);
    if (copy.code !== 0) throw new Error(`Could not copy to the clipboard: ${copy.stderr.trim().slice(0, 300)}`);
  } finally {
    rmSync(file, { force: true });
  }
  const open = await ctx.run(bins.open, ['-b', BUNDLE_ID]);
  if (open.code !== 0) throw new Error('Claude desktop did not open. Is it installed?');
  return { detail: 'Copied. Paste in Claude with Cmd+V' };
}
