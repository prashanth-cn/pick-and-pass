(() => {
  // Target list helpers shared by the prompt UI, the service worker and the tests.
  const STATE_RANK = { idle: 0, working: 1, unknown: 2, blocked: 3 };

  function basename(path) {
    return (path || '').split('/').filter(Boolean).pop() || path || '';
  }

  function targetKey(t) {
    if (t.kind === 'rex-pane') return `rex:${t.blockId}`;
    if (t.kind === 'new-session') return `new:${t.cwd}`;
    return 'desktop';
  }

  function targetLabel(t) {
    return t.title || basename(t.cwd);
  }

  // The bridge rejects a label over 200 characters, so cut a long pane title before sending.
  function cutLabel(label) {
    return label.slice(0, 200);
  }

  // recent: {key: ms}. Recently used first (newest first), then by state, then by label A-Z.
  function orderTargets(entries, recent = {}) {
    const rank = (t) => STATE_RANK[t.state] ?? STATE_RANK.unknown;
    return [...entries].sort((a, b) => {
      const ra = recent[targetKey(a)];
      const rb = recent[targetKey(b)];
      if (ra !== undefined || rb !== undefined) {
        if (ra === undefined) return 1;
        if (rb === undefined) return -1;
        if (ra !== rb) return rb - ra;
      }
      return rank(a) - rank(b) || targetLabel(a).localeCompare(targetLabel(b));
    });
  }

  const HOST_MISSING = 'Specified native messaging host not found.';

  // Plain text for an error from chrome.runtime.sendNativeMessage.
  function nativeError(message) {
    if (message === HOST_MISSING) return 'Bridge not installed. Run "just install" in the pick-to-claude folder.';
    return message;
  }

  // Status line of the options page from a `ping` reply.
  function pingText(r) {
    const part = (name, found) =>
      found ? `${name} found` : `${name} not found (install ${name}, then run "just install" again)`;
    return `Bridge OK (v${r.version}), ${part('rex', r.rex)}, ${part('claude', r.claude)}`;
  }

  const api = { basename, targetKey, targetLabel, cutLabel, orderTargets, nativeError, pingText };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.P2C = Object.assign(globalThis.P2C || {}, api);
})();
