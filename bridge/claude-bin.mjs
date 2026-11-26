import { accessSync, constants, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';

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
