import { createHash } from 'node:crypto';

// Chrome derives the extension ID from the public key: SHA-256 of the DER bytes,
// first 32 hex chars, each 0-f mapped to a-p.
export function extensionId(base64Key) {
  const hex = createHash('sha256').update(Buffer.from(base64Key, 'base64')).digest('hex').slice(0, 32);
  return [...hex].map((c) => String.fromCharCode('a'.charCodeAt(0) + Number.parseInt(c, 16))).join('');
}

// The IDs the Chrome Web Store and Edge Add-ons give the published extension (the owner fills them in after the first upload).
export const STORE_IDS = { chrome: '', edge: '' };

// Anchored: no trimming, no prefix or suffix match.
export const ID_RE = /^[a-p]{32}$/;

// The pinned dev ID (derived from the manifest key, so trusted; dropped only when empty) first, then the extra IDs
// that match ID_RE; anything else is dropped and duplicates are removed.
export function allowedIds(pinned, extra = []) {
  const list = Array.isArray(extra) ? extra.filter((id) => typeof id === 'string' && ID_RE.test(id)) : [];
  return [...new Set([pinned, ...list].filter(Boolean))];
}
