import assert from 'node:assert/strict';
import { test } from 'node:test';
import { run } from '../../bridge/run.mjs';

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
