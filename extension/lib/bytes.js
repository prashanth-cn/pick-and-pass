(() => {
  // ArrayBuffer to base64 in chunks (a single btoa over a large spread overflows the call stack).
  function toBase64(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
  }

  const api = { toBase64 };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.P2C = Object.assign(globalThis.P2C || {}, api);
})();
