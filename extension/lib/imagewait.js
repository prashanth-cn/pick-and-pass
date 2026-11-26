(() => {
  // The wait of a pick's staging for the picker's image message, one per tab. Pure, so node can test it.

  // expect(tabId, token, url) -> Promise of the image: deliver()'s image, {url, error} after timeoutMs, or
  // undefined when the pick is dropped or replaced. A later expect for the same tab drops the earlier wait.
  function createImageWaits(timeoutMs) {
    const waits = new Map(); // tabId -> {token, resolve}
    return {
      expect(tabId, token, url) {
        waits.get(tabId)?.resolve(undefined);
        return new Promise((resolve) => {
          const finish = (image) => {
            clearTimeout(timer);
            if (waits.get(tabId)?.token === token) waits.delete(tabId);
            resolve(image);
          };
          const timer = setTimeout(() => finish({ url, error: 'the image did not arrive in time' }), timeoutMs);
          waits.set(tabId, { token, resolve: finish });
        });
      },
      // Only the message that carries the token of the pick being waited for counts.
      deliver(tabId, token, image) {
        const wait = waits.get(tabId);
        if (wait?.token === token) wait.resolve(image);
      },
      drop(tabId) {
        waits.get(tabId)?.resolve(undefined);
      },
    };
  }

  const api = { createImageWaits };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.P2C = Object.assign(globalThis.P2C || {}, api);
})();
