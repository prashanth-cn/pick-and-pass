import { createHash } from 'node:crypto';

// Chrome derives the extension ID from the public key: SHA-256 of the DER bytes,
// first 32 hex chars, each 0-f mapped to a-p.
export function extensionId(base64Key) {
  const hex = createHash('sha256').update(Buffer.from(base64Key, 'base64')).digest('hex').slice(0, 32);
  return [...hex].map((c) => String.fromCharCode('a'.charCodeAt(0) + Number.parseInt(c, 16))).join('');
}
