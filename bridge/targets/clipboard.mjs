// Universal clipboard target (macOS, Linux, Windows). Writes text to a 0600 file in the pick folder (deleted in
// finally) on macOS/Windows and passes only the path to the OS tool (L2, L3, L7); on Linux pipes via stdin.
import { chmodSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const MAC_JXA =
  "ObjC.import('AppKit');function run(argv){const t=$.NSString.stringWithContentsOfFileEncodingError(argv[0],$.NSUTF8StringEncoding,null);const pb=$.NSPasteboard.generalPasteboard;pb.clearContents;const it=$.NSPasteboardItem.alloc.init;it.setStringForType(t,$.NSPasteboardTypeString);if(argv.length>1){it.setDataForType($.NSData.dataWithContentsOfFile(argv[1]),$.NSPasteboardTypePNG)}pb.writeObjects($.NSArray.arrayWithObject(it));return 'ok'}";

const WIN_PS = 'Get-Content -Raw -Encoding UTF8 -LiteralPath $args[0] | Set-Clipboard';

export async function copyText(ctx, { text, dir }) {
  const platform = ctx.platform ?? process.platform;
  const bins = ctx.config.bins ?? {};

  if (platform === 'linux') {
    for (const [bin, args] of [
      ['wl-copy', []],
      ['xclip', ['-selection', 'clipboard']],
      ['xsel', ['--clipboard', '--input']],
    ]) {
      let r;
      try {
        r = await ctx.run(bin, args, { input: text, detachOutput: true });
      } catch (err) {
        if (err.code === 'ENOENT') continue;
        throw err;
      }
      if (r.code !== 0)
        throw new Error(
          `Could not copy to the clipboard: ${
            String(r.stderr ?? '')
              .trim()
              .slice(0, 300) || `exit code ${r.code}`
          }`,
        );
      return;
    }
    throw new Error('Could not copy to the clipboard: install wl-copy, xclip or xsel');
  }

  const file = join(dir, 'message.txt');
  rmSync(file, { force: true }); // a planted symlink is removed, never followed
  writeFileSync(file, text, { mode: 0o600, flag: 'wx' });
  try {
    if (platform !== 'win32') chmodSync(file, 0o600);
    const copy =
      platform === 'win32'
        ? await ctx.run('powershell.exe', ['-NoProfile', '-Command', WIN_PS, file])
        : await ctx.run(bins.osascript || '/usr/bin/osascript', ['-l', 'JavaScript', '-e', MAC_JXA, file]);
    if (copy.code !== 0) {
      throw new Error(
        `Could not copy to the clipboard: ${String(copy.stderr ?? '')
          .trim()
          .slice(0, 300)}`,
      );
    }
  } finally {
    rmSync(file, { force: true });
  }
}

export async function send(ctx, _target, { text, dir }) {
  await copyText(ctx, { text, dir });
  return { detail: 'Copied to clipboard.' };
}
