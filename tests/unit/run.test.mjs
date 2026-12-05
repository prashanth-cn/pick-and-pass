import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { run, runAttached, spawnDetached } from '../../bridge/run.mjs';

test('run-a: a child that ignores SIGTERM is killed at the timeout', { timeout: 5000 }, async () => {
  const t0 = Date.now();
  await assert.rejects(
    run(process.execPath, ['-e', "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"], { timeoutMs: 300 }),
    /timed out/,
  );
  assert.ok(Date.now() - t0 < 3000);
});

test('run-b: a child that exits without reading 8 MB of input does not crash the caller', async () => {
  const r = await run(process.execPath, ['-e', 'process.exit(0)'], { input: 'x'.repeat(8 * 1024 * 1024) });
  assert.equal(r.code, 0);
});

test("run-c: without input the child's stdin ends", async () => {
  const r = await run(process.execPath, ['-e', "process.stdin.resume();process.stdin.on('end',()=>process.exit(0))"], {
    timeoutMs: 2000,
  });
  assert.equal(r.code, 0);
});

test('run-e: spawnDetached resolves once the child started, without waiting for it to exit', async () => {
  const t0 = Date.now();
  await spawnDetached(process.execPath, ['-e', 'setTimeout(()=>{},3000)']);
  assert.ok(Date.now() - t0 < 1000, `took ${Date.now() - t0} ms`);
});

test('run-f: spawnDetached of a missing file rejects with "could not run"', async () => {
  await assert.rejects(spawnDetached(join(tmpdir(), 'p2c-no-such-bin-xyz'), []), /could not run/);
});

test('run-g: runAttached passes the exit code on and runs in cwd', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p2c-att-'));
  const real = realpathSync(dir);
  const r = await runAttached(
    process.execPath,
    ['-e', `process.exit(require('fs').realpathSync(process.cwd())===${JSON.stringify(real)}?7:1)`],
    { cwd: dir },
  );
  assert.deepEqual(r, { code: 7 });
});

test('run-h: detachOutput resolves on parent exit without waiting on a forked background child', async () => {
  const t0 = Date.now();
  const script =
    "const {spawn}=require('child_process');const c=spawn(process.execPath,['-e','setTimeout(()=>{},3000)'],{detached:true,stdio:'ignore'});c.unref();process.exit(0);";
  const r = await run(process.execPath, ['-e', script], { input: 'hello', timeoutMs: 3000, detachOutput: true });
  assert.deepEqual(r, { code: 0, stdout: '', stderr: '' });
  assert.ok(Date.now() - t0 < 1000, `took ${Date.now() - t0} ms`);
});
