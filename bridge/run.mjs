import { execFile, spawn } from 'node:child_process';

// The only place the bridge starts another program: argv array, no shell.
// detachOutput: ignore stdout/stderr and resolve on parent exit so clipboard daemons (wl-copy, xclip) that fork and
// keep serving selections never hold pipes open until timeoutMs.
export function run(file, args, { input, timeoutMs = 5000, detachOutput = false } = {}) {
  if (detachOutput) {
    return new Promise((resolve, reject) => {
      let done = false;
      const child = spawn(file, args, { stdio: ['pipe', 'ignore', 'ignore'] });
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        try {
          child.kill('SIGKILL');
        } catch {}
        reject(new Error(`${file} could not run: timed out`));
      }, timeoutMs);
      child.once('error', (err) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(Object.assign(new Error(`${file} could not run: ${err.message}`), { code: err.code }));
      });
      child.once('exit', (code, signal) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (code === null) reject(new Error(`${file} could not run: killed by ${signal}`));
        else resolve({ code, stdout: '', stderr: '' });
      });
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    });
  }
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

// A terminal window that outlives the host: its own process group, no stdio, never waited for. Resolves once started.
export function spawnDetached(file, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { detached: true, stdio: 'ignore' });
    child.once('error', (err) =>
      reject(Object.assign(new Error(`${file} could not run: ${err.message}`), { code: err.code })),
    );
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

// launch.mjs only: claude on the terminal the user sees (stdin, stdout and stderr are the terminal's).
export function runAttached(file, args, { cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', (code) => resolve({ code: code ?? 1 }));
  });
}
