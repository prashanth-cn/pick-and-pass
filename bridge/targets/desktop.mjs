// The Claude desktop target (macOS only): copy the message to the clipboard, then bring Claude desktop to the front.
// The text goes to a 0600 file in the pick folder and only its path reaches osascript's argv (never a script string).
import { chmodSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const JXA =
  "ObjC.import('AppKit');function run(argv){const t=$.NSString.stringWithContentsOfFileEncodingError(argv[0],$.NSUTF8StringEncoding,null);const pb=$.NSPasteboard.generalPasteboard;pb.clearContents;const it=$.NSPasteboardItem.alloc.init;it.setStringForType(t,$.NSPasteboardTypeString);if(argv.length>1){it.setDataForType($.NSData.dataWithContentsOfFile(argv[1]),$.NSPasteboardTypePNG)}pb.writeObjects($.NSArray.arrayWithObject(it));return 'ok'}";

export const BUNDLE_ID = 'com.anthropic.claudefordesktop';

export function available(ctx) {
  return (ctx.platform ?? process.platform) === 'darwin' && existsSync(ctx.config.desktopApp);
}

export async function send(ctx, target, { text, dir }) {
  const { bins } = ctx.config;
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
