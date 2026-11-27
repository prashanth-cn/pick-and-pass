import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { encode, readOne, writeOne } from '../../bridge/protocol.mjs';

test('encode writes a little-endian length and UTF-8 JSON', () => {
  const buf = encode({ a: 'é' });
  assert.equal(buf.readUInt32LE(0), buf.length - 4);
  assert.deepEqual(JSON.parse(buf.subarray(4).toString('utf8')), { a: 'é' });
});

test('readOne decodes a message that arrives in small chunks', async () => {
  const stream = new PassThrough();
  const done = readOne(stream);
  const buf = encode({ op: 'ping', text: 'héllo' });
  for (let i = 0; i < buf.length; i += 3) stream.write(buf.subarray(i, i + 3));
  assert.deepEqual(await done, { op: 'ping', text: 'héllo' });
});

test('readOne rejects when the input closes early', async () => {
  const stream = new PassThrough();
  const done = readOne(stream);
  stream.end(encode({ a: 1 }).subarray(0, 5));
  await assert.rejects(done, /closed before/);
});

test('writeOne writes a frame and refuses a reply over 1 MB', async () => {
  const stream = new PassThrough();
  await writeOne(stream, { ok: true });
  assert.deepEqual(JSON.parse(stream.read().subarray(4).toString()), { ok: true });
  assert.throws(() => writeOne(stream, { big: 'x'.repeat(1_000_001) }), /larger than 1 MB/);
});

test('protocol-c: readOne joins a message in 1000 chunks once', async () => {
  const buf = encode({ text: 'x'.repeat(4 * 1024 * 1024) });
  const real = Buffer.concat;
  let calls = 0;
  Buffer.concat = (...args) => {
    calls++;
    return real(...args);
  };
  try {
    const stream = new PassThrough();
    const done = readOne(stream);
    for (let i = 0; i < buf.length; i += 4096) stream.write(buf.subarray(i, i + 4096));
    assert.equal((await done).text.length, 4 * 1024 * 1024);
  } finally {
    Buffer.concat = real;
  }
  assert.ok(calls <= 2, `${calls} concat calls`);
});
