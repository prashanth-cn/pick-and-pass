import { accessSync, constants, lstatSync, statSync } from 'node:fs';
import { isAbsolute, win32 } from 'node:path';

// True when bins.claude is an absolute path to a file this user can run. A bare name such as "claude" is not enough:
// rex would start it with its own PATH and the window would die after the UI said "Started".
export function claudeUsable(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) return false;
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

// True when a configured CLI binary path can be run on `platform`.
// On win32, wt.exe is an app execution alias that stat cannot read, so lstatSync not-a-directory is used.
export function binUsable(path, platform = process.platform) {
  if (platform !== 'win32') return claudeUsable(path);
  if (typeof path !== 'string' || !win32.isAbsolute(path)) return false;
  try {
    return !lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}
