// Chrome native messaging framing: 4-byte little-endian length + UTF-8 JSON.
const MAX_REPLY = 1_000_000; // Chrome's limit for host -> extension messages
const MAX_REQUEST = 64 * 1024 * 1024; // Chrome's limit for extension -> host messages

export function encode(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  return Buffer.concat([head, body]);
}

export function readOne(stream) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let len = -1;
    const done = (fn, value) => {
      stream.off('data', onData);
      stream.off('end', onEnd);
      stream.off('error', onError);
      stream.pause();
      fn(value);
    };
    const onData = (chunk) => {
      chunks.push(chunk);
      total += chunk.length;
      if (len < 0 && total >= 4) {
        len = (chunks[0].length >= 4 ? chunks[0] : Buffer.concat(chunks, total)).readUInt32LE(0);
        if (len > MAX_REQUEST) return done(reject, new Error('Message too large'));
      }
      if (len < 0 || total < 4 + len) return;
      // One concat at the end: a 40 MB request in 64 KB chunks would otherwise copy the buffer 600 times.
      const buf = Buffer.concat(chunks, total);
      try {
        done(resolve, JSON.parse(buf.subarray(4, 4 + len).toString('utf8')));
      } catch {
        done(reject, new Error('Message is not valid JSON'));
      }
    };
    const onEnd = () => done(reject, new Error('Input closed before a full message arrived'));
    const onError = (err) => done(reject, err);
    stream.on('data', onData);
    stream.on('end', onEnd);
    stream.on('error', onError);
    stream.resume();
  });
}

export function writeOne(stream, obj) {
  const buf = encode(obj);
  if (buf.length - 4 > MAX_REPLY) throw new Error('Reply is larger than 1 MB');
  return new Promise((resolve, reject) => stream.write(buf, (err) => (err ? reject(err) : resolve())));
}
