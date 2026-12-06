// Native OS directory chooser, invoked via bridge/run.mjs with fixed scripts and zero user input (L2).
export const PICK_FOLDER_TIMEOUT_MS = 120000;

const MAC_JXA =
  "const a=Application.currentApplication();a.includeStandardAdditions=true;a.activate();try{a.chooseFolder({withPrompt:'Choose a folder for the new session'}).toString()}catch(e){if(e.errorNumber===-128)'';else throw e}";

const WIN_PS =
  "Add-Type -AssemblyName System.Windows.Forms;$d=New-Object System.Windows.Forms.FolderBrowserDialog;$d.Description='Choose a folder for the new session';if($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK){Write-Output $d.SelectedPath}";

export async function pickFolder(ctx) {
  const platform = ctx.platform ?? process.platform;
  const bins = ctx.config.bins ?? {};
  const opts = { timeoutMs: PICK_FOLDER_TIMEOUT_MS };

  if (platform === 'darwin') {
    const r = await ctx.run(bins.osascript || '/usr/bin/osascript', ['-l', 'JavaScript', '-e', MAC_JXA], opts);
    if (r.code === 0) {
      const p = String(r.stdout ?? '').trim();
      return { path: p || null };
    }
    if (/-128\b|User canceled/i.test(String(r.stderr ?? ''))) return { path: null };
    throw new Error('Could not open the folder picker.');
  }

  if (platform === 'linux') {
    for (const [bin, args] of [
      ['zenity', ['--file-selection', '--directory', '--title=Choose a folder']],
      ['kdialog', ['--getexistingdirectory']],
    ]) {
      let r;
      try {
        r = await ctx.run(bin, args, opts);
      } catch (err) {
        if (err.code === 'ENOENT') continue;
        throw err;
      }
      if (r.code === 0) {
        const p = String(r.stdout ?? '').trim();
        return { path: p || null };
      }
      if (r.code === 1) return { path: null };
      throw new Error('Could not open the folder picker.');
    }
    throw new Error('No folder picker found (install zenity or kdialog).');
  }

  if (platform === 'win32') {
    const r = await ctx.run('powershell.exe', ['-NoProfile', '-STA', '-Command', WIN_PS], opts);
    if (r.code === 0) {
      const p = String(r.stdout ?? '').trim();
      return { path: p || null };
    }
    throw new Error('Could not open the folder picker.');
  }

  throw new Error('Folder picker is not supported on this OS.');
}
