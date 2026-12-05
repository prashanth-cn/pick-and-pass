(() => {
  // Target list helpers shared by the prompt UI, the service worker and the tests.
  const STATE_RANK = { idle: 0, working: 1, unknown: 2, blocked: 3 };

  function basename(path) {
    return (path || '').split('/').filter(Boolean).pop() || path || '';
  }

  function targetKey(t) {
    if (t.kind === 'mod') return `mod:${t.modId}`;
    if (t.kind === 'rex-pane') return `rex:${t.blockId}`;
    if (t.kind === 'herdr-pane') return `herdr:${t.herdrId}`;
    if (t.kind === 'new-session') return `new:${t.cwd}`;
    if (t.kind === 'clipboard') return 'clipboard';
    return t.mode === 'link' ? 'desktop-link' : 'desktop';
  }

  function targetLabel(t) {
    return t.title || basename(t.cwd);
  }

  // The bridge rejects a label over 200 characters, so cut a long pane title before sending.
  function cutLabel(label) {
    return label.slice(0, 200);
  }

  // When t was last used. A mod session inside a Rex pane also inherits the pane's history (the larger of the two).
  function recentOf(t, recent) {
    const own = recent[targetKey(t)];
    if (t.kind !== 'mod' || !t.rexBlock) return own;
    const pane = recent[`rex:${t.rexBlock}`];
    return own === undefined ? pane : pane === undefined ? own : Math.max(own, pane);
  }

  const KIND_RANK = (t) => (t.kind === 'mod' ? 0 : 1);

  // recent: {key: ms}. Recently used first (newest first), then mod before pane, then by state, then by label A-Z.
  function orderTargets(entries, recent = {}) {
    const rank = (t) => STATE_RANK[t.state] ?? STATE_RANK.unknown;
    return [...entries].sort((a, b) => {
      const ra = recentOf(a, recent);
      const rb = recentOf(b, recent);
      if (ra !== undefined || rb !== undefined) {
        if (ra === undefined) return 1;
        if (rb === undefined) return -1;
        if (ra !== rb) return rb - ra;
      }
      return KIND_RANK(a) - KIND_RANK(b) || rank(a) - rank(b) || targetLabel(a).localeCompare(targetLabel(b));
    });
  }

  // The entry to preselect: the newest used one; with none used, the first running pane, else the first new-session entry.
  function preselect(panes, newTargets, recent = {}) {
    const all = [...panes, ...newTargets];
    if (all.some((t) => recentOf(t, recent) !== undefined)) return orderTargets(all, recent)[0];
    return orderTargets(panes, recent)[0] ?? newTargets[0];
  }

  // A mod session listed as a pane for newSessionTargets: its Rex session id sits in rexSessionId.
  function modAsPane(m) {
    return { ...m, sessionId: m.rexSessionId };
  }

  // /Users/me/x -> ~/x when it sits under home (whole path segments only).
  function tildePath(path, home) {
    if (home && path === home) return '~';
    return home && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
  }

  function expandHome(path, home) {
    return home && (path === '~' || path.startsWith('~/')) ? home + path.slice(1) : path;
  }

  const AGENT_LABELS = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity' };

  // The text of a Claude Code session or Rex/Herdr pane entry in the target list: optional agent prefix, label, folder, session name, state.
  function optionText(t, home) {
    const showAgent =
      (t.kind === 'rex-pane' && t.agent && t.agent !== 'claude') || (t.kind === 'herdr-pane' && t.agent);
    const prefix = showAgent ? `${AGENT_LABELS[t.agent] ?? t.agent} · ` : '';
    const state = t.state === 'working' ? ' · working' : t.state === 'blocked' ? ' · waiting for you' : '';
    return `${prefix}${targetLabel(t)} — ${tildePath(t.cwd, home)}${t.session ? ` · ${t.session}` : ''}${state}`;
  }

  const NEW_SESSION_LIMIT = 6;

  // Throwaway OS temp roots are skipped when auto-suggesting session folders from live panes.
  function isTempPath(path) {
    if (typeof path !== 'string' || !path) return false;
    const norm = path.replaceAll('\\', '/');
    return /^\/(?:private\/)?var\/folders(?:\/|$)|\/AppData\/Local\/Temp(?:\/|$)/i.test(norm);
  }

  // The "New session" entries: each distinct cwd of (recent `new:` keys, newest first) then (non-temp pane cwds, in
  // orderTargets order), at most `limit`. sessionId = session of the most recent `rex:` key whose pane is still listed.
  function newSessionTargets({ panes, sessions, recent = {}, home = '', limit = NEW_SESSION_LIMIT }) {
    const listed = new Set(sessions.map((s) => s.sessionId));
    const lastPane = panes
      .filter((p) => recentOf(p, recent) !== undefined && listed.has(p.sessionId))
      .sort((a, b) => recentOf(b, recent) - recentOf(a, recent))[0];
    const recentCwds = Object.keys(recent)
      .filter((k) => k.startsWith('new:'))
      .sort((a, b) => recent[b] - recent[a])
      .map((k) => expandHome(k.slice(4), home));
    const paneCwds = orderTargets(panes, recent)
      .map((p) => p.cwd)
      .filter((cwd) => !isTempPath(cwd));
    const cwds = [...new Set([...recentCwds, ...paneCwds].filter(Boolean))].slice(0, limit);
    return cwds.map((cwd) => ({ kind: 'new-session', cwd, ...(lastPane && { sessionId: lastPane.sessionId }) }));
  }

  // The mod's delivery note (tooltip of the target list). Claude Code labels a plugin's prompt even when the mod
  // submits it as the user, so never say the pick looks typed.
  const MOD_NOTE = 'Arrives in Claude Code as a message from the pick-and-pass plugin.';

  // Status when the mod session was busy: the message waits for the current turn.
  function modQueuedText(label) {
    return `Queued in ${label}. It will run when Claude finishes its current turn.`;
  }

  const HOST_MISSING = 'Specified native messaging host not found.';

  // Plain text for an error from chrome.runtime.sendNativeMessage.
  function nativeError(message) {
    if (message === HOST_MISSING) return 'Bridge not installed. Run "just install" in the pick-and-pass folder.';
    return message;
  }

  // Status line of the options page from a `ping` reply.
  function pingText(r) {
    const part = (name, found) =>
      found ? `${name} found` : `${name} not found (install ${name}, then run "just install" again)`;
    return `Bridge OK (v${r.version}), ${part('rex', r.rex)}, ${part('claude', r.claude)}`;
  }

  function pickTerminal(terminals, saved) {
    if (saved && terminals.some((t) => t.id === saved)) return saved;
    return terminals[0]?.id ?? '';
  }

  function terminalsText(terminals) {
    if (!terminals?.length) return 'No terminal found. Install one (or Rex), then run "just install" again.';
    return `Found: ${terminals.map((t) => t.name).join(', ')}.`;
  }

  function pickAgent(agents, saved) {
    if (saved && agents.some((a) => a.id === saved)) return saved;
    return agents[0]?.id ?? 'claude';
  }

  function agentsText(agents) {
    if (!agents?.length)
      return 'No coding agent CLI found. Install claude, codex or agy, then run "just install" again.';
    return `Found: ${agents.map((a) => a.name).join(', ')}.`;
  }

  // The same lists as the bridge (bridge/validate.mjs); the bridge checks them again.
  const MODELS = ['best', 'opus', 'sonnet', 'haiku', 'fable', 'opus[1m]', 'sonnet[1m]', 'opusplan'];
  const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

  // model and effort for the send target: only a listed, non-empty value is kept.
  function sessionOptions(model, effort, models = MODELS, efforts = EFFORTS) {
    return {
      ...(models.includes(model) && { model }),
      ...(efforts.includes(effort) && { effort }),
    };
  }

  const api = {
    MODELS,
    EFFORTS,
    sessionOptions,
    pickAgent,
    agentsText,
    pickTerminal,
    terminalsText,
    basename,
    targetKey,
    targetLabel,
    cutLabel,
    orderTargets,
    recentOf,
    modAsPane,
    MOD_NOTE,
    modQueuedText,
    preselect,
    tildePath,
    optionText,
    expandHome,
    isTempPath,
    newSessionTargets,
    nativeError,
    pingText,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.P2C = Object.assign(globalThis.P2C || {}, api);
})();
