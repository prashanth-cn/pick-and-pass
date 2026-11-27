import { execFile } from 'node:child_process';

// The only place the bridge starts another program: argv array, no shell.
export function run(file, args, { input, timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      { timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' },
      (err, stdout, stderr) => {
        if (err && typeof err.code !== 'number') {
          reject(
            Object.assign(new Error(`${file} could not run: ${err.killed ? 'timed out' : err.message}`), {
              code: err.code,
            }),
          );
          return;
        }
        resolve({ code: err ? err.code : 0, stdout, stderr });
      },
    );
    child.stdin.on('error', () => {}); // a child that exits without reading its input must not crash the host (EPIPE)
    child.stdin.end(input); // no input: end stdin at once, so a child that reads it does not wait for the timeout
  });
}
