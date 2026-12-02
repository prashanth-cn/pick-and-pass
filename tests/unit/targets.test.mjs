import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const {
  agentsText,
  cutLabel,
  expandHome,
  isTempPath,
  nativeError,
  MOD_NOTE,
  modAsPane,
  modQueuedText,
  newSessionTargets,
  optionText,
  orderTargets,
  pickAgent,
  pickTerminal,
  pingText,
  preselect,
  recentOf,
  sessionOptions,
  targetKey,
  targetLabel,
  terminalsText,
  tildePath,
} = createRequire(import.meta.url)('../../extension/lib/targets.js');

const pane = (blockId, state, title, cwd = '/tmp/x') => ({
  kind: 'rex-pane',
  blockId,
  sessionId: 's',
  state,
  title,
  cwd,
});

const mod = (modId, over = {}) => ({ kind: 'mod', modId, state: 'idle', title: '', cwd: '/tmp/x', ...over });

test('targetKey', () => {
  assert.equal(targetKey(pane('block:1', 'idle')), 'rex:block:1');
  assert.equal(targetKey({ kind: 'new-session', cwd: '/a' }), 'new:/a');
  assert.equal(targetKey({ kind: 'desktop' }), 'desktop');
  assert.equal(targetKey({ kind: 'desktop', mode: 'copy' }), 'desktop');
  assert.equal(targetKey({ kind: 'desktop', mode: 'link' }), 'desktop-link');
  assert.equal(targetKey(mod('m1')), 'mod:m1');
});

test('targetLabel falls back to the folder name', () => {
  assert.equal(targetLabel(pane('b', 'idle', '', '/tmp/p2c-a')), 'p2c-a');
  assert.equal(targetLabel(pane('b', 'idle', 'Plan', '/tmp/p2c-a')), 'Plan');
});

test('without history: idle, working, unknown, blocked, then label A-Z', () => {
  const entries = [
    pane('b1', 'blocked', 'A'),
    pane('b2', 'unknown', 'A'),
    pane('b3', 'working', 'A'),
    pane('b4', 'idle', 'Z'),
    pane('b5', 'idle', 'M'),
  ];
  assert.deepEqual(
    orderTargets(entries, {}).map((t) => t.blockId),
    ['b5', 'b4', 'b3', 'b2', 'b1'],
  );
});

test('recent targets come first, newest first', () => {
  const entries = [pane('b1', 'idle', 'A'), pane('b2', 'blocked', 'B'), pane('b3', 'working', 'C')];
  const recent = { 'rex:b2': 100, 'rex:b3': 200 };
  assert.deepEqual(
    orderTargets(entries, recent).map((t) => t.blockId),
    ['b3', 'b2', 'b1'],
  );
});

test('orderTargets does not change its input', () => {
  const entries = [pane('b1', 'blocked', 'A'), pane('b2', 'idle', 'B')];
  orderTargets(entries, {});
  assert.equal(entries[0].blockId, 'b1');
});

test('nativeError explains a missing host and passes other errors through', () => {
  assert.equal(
    nativeError('Specified native messaging host not found.'),
    'Bridge not installed. Run "just install" in the pick-and-pass folder.',
  );
  assert.equal(nativeError('boom'), 'boom');
});

test('cutLabel keeps a label of 200 characters or fewer and cuts a longer one to 200', () => {
  assert.equal(cutLabel('abc'), 'abc');
  assert.equal(cutLabel('a'.repeat(200)).length, 200);
  assert.equal(cutLabel('a'.repeat(250)).length, 200);
  assert.equal(cutLabel(targetLabel(pane('b', 'idle', 'T'.repeat(250)))), 'T'.repeat(200));
});

test('pingText names what the bridge found', () => {
  assert.equal(pingText({ version: '0.1.0', rex: true, claude: true }), 'Bridge OK (v0.1.0), rex found, claude found');
  assert.equal(
    pingText({ version: '0.1.0', rex: false, claude: false }),
    'Bridge OK (v0.1.0), rex not found (install rex, then run "just install" again), claude not found (install claude, then run "just install" again)',
  );
  assert.equal(
    pingText({ version: '0.1.0', rex: true, claude: false }),
    'Bridge OK (v0.1.0), rex found, claude not found (install claude, then run "just install" again)',
  );
  assert.equal(
    pingText({ version: '0.1.0', rex: false, claude: true }),
    'Bridge OK (v0.1.0), rex not found (install rex, then run "just install" again), claude found',
  );
});

test('tildePath and expandHome only touch whole path segments', () => {
  assert.equal(tildePath('/Users/x/p', '/Users/x'), '~/p');
  assert.equal(tildePath('/Users/x', '/Users/x'), '~');
  assert.equal(tildePath('/Users/xy/p', '/Users/x'), '/Users/xy/p');
  assert.equal(tildePath('/tmp/p', ''), '/tmp/p');
  assert.equal(expandHome('~/p', '/Users/x'), '/Users/x/p');
  assert.equal(expandHome('~', '/Users/x'), '/Users/x');
  assert.equal(expandHome('~y/p', '/Users/x'), '~y/p');
});

const S1 = 's1';
const S2 = 's2';
const sessions = [{ sessionId: S1 }, { sessionId: S2 }];
const inS = (blockId, sessionId, cwd, state = 'idle') => ({ ...pane(blockId, state, '', cwd), sessionId });
const cwds = (list) => list.map((t) => t.cwd);

test('newSessionTargets: recent new: cwds first (newest first), then pane cwds, no duplicates', () => {
  const panes = [inS('b1', S1, '/p/a'), inS('b2', S1, '/p/b'), inS('b3', S2, '/p/a', 'working')];
  const recent = { 'new:/p/z': 100, 'new:/p/b': 200 };
  const out = newSessionTargets({ panes, sessions, recent });
  assert.deepEqual(cwds(out), ['/p/b', '/p/z', '/p/a']);
  assert.ok(out.every((t) => t.kind === 'new-session'));
});

test('newSessionTargets: at most 6, recent ones kept first', () => {
  const panes = ['a', 'b', 'c', 'd', 'e'].map((n, i) => inS(`b${i}`, S1, `/p/${n}`));
  const recent = { 'new:/p/old1': 1, 'new:/p/old2': 2, 'new:/p/old3': 3 };
  const out = newSessionTargets({ panes, sessions, recent });
  assert.equal(out.length, 6);
  assert.deepEqual(cwds(out).slice(0, 3), ['/p/old3', '/p/old2', '/p/old1']);
  assert.equal(newSessionTargets({ panes, sessions, recent, limit: 2 }).length, 2);
});

test('newSessionTargets: sessionId is the session of the most recent rex: key that is still listed', () => {
  const panes = [inS('b1', S1, '/p/a'), inS('b2', S2, '/p/b')];
  const ids = (recent, ss = sessions) => newSessionTargets({ panes, sessions: ss, recent }).map((t) => t.sessionId);
  assert.deepEqual(ids({ 'rex:b1': 5, 'rex:b2': 9 }), [S2, S2]);
  assert.deepEqual(ids({ 'rex:b1': 5, 'rex:gone': 99 }), [S1, S1]);
  assert.deepEqual(ids({ 'rex:b2': 9 }, [{ sessionId: S1 }]), [undefined, undefined]);
  assert.deepEqual(ids({}), [undefined, undefined]);
  assert.ok(!('sessionId' in newSessionTargets({ panes, sessions, recent: {} })[0]));
});

test('newSessionTargets: a recent ~ path and the pane cwd under home are one entry', () => {
  const panes = [inS('b1', S1, '/Users/x/p')];
  const out = newSessionTargets({ panes, sessions, recent: { 'new:~/p': 1 }, home: '/Users/x' });
  assert.deepEqual(cwds(out), ['/Users/x/p']);
});

test('newSessionTargets: nothing known gives an empty list', () => {
  assert.deepEqual(newSessionTargets({ panes: [], sessions: [], recent: {} }), []);
});

test('preselect with no history takes the first running pane, even when a new-session entry ranks equal', () => {
  const panes = [pane('b1', 'blocked', 'Z'), pane('b2', 'blocked', 'A')];
  const fresh = [
    { kind: 'new-session', cwd: '/tmp/a' },
    { kind: 'new-session', cwd: '/tmp/b' },
  ];
  assert.equal(orderTargets([...panes, ...fresh], {})[0].kind, 'new-session');
  assert.equal(preselect(panes, fresh, {}).blockId, 'b2');
  assert.equal(preselect([], fresh, {}).cwd, '/tmp/a');
  assert.equal(preselect([], [], {}), undefined);
});

test('preselect with history takes the newest used entry, pane or new session', () => {
  const panes = [pane('b1', 'idle', 'A')];
  const fresh = [{ kind: 'new-session', cwd: '/tmp/a' }];
  assert.equal(preselect(panes, fresh, { 'new:/tmp/a': 5, 'rex:b1': 3 }).kind, 'new-session');
  assert.equal(preselect(panes, fresh, { 'new:/tmp/a': 5, 'rex:b1': 9 }).blockId, 'b1');
});

test('a mod with no history sorts above an idle pane, even when the pane label sorts first', () => {
  const entries = [pane('b1', 'idle', 'A'), mod('m1', { title: 'Z' })];
  assert.deepEqual(
    orderTargets(entries, {}).map((t) => t.kind),
    ['mod', 'rex-pane'],
  );
});

test('a recent pane beats a non-recent mod', () => {
  const entries = [mod('m1'), pane('b1', 'idle', 'A')];
  assert.equal(orderTargets(entries, { 'rex:b1': 5 })[0].kind, 'rex-pane');
});

test('recentOf: a mod in a Rex pane takes the larger of its own and the pane history', () => {
  const m = mod('m1', { rexBlock: 'b1' });
  assert.equal(recentOf(m, { 'rex:b1': 7 }), 7);
  assert.equal(recentOf(m, { 'mod:m1': 9, 'rex:b1': 7 }), 9);
  assert.equal(recentOf(m, { 'mod:m1': 3, 'rex:b1': 7 }), 7);
  assert.equal(recentOf(m, {}), undefined);
  assert.equal(recentOf(mod('m2'), { 'rex:b1': 7 }), undefined);
  assert.equal(recentOf(pane('b1', 'idle', 'A'), { 'rex:b1': 7 }), 7);
});

test('a mod with rexBlock b1 gets the recency of rex:b1', () => {
  const entries = [pane('b2', 'idle', 'A'), mod('m1', { rexBlock: 'b1' }), pane('b3', 'idle', 'B')];
  assert.equal(orderTargets(entries, { 'rex:b1': 50, 'rex:b2': 10 })[0].modId, 'm1');
});

test('preselect picks the mod when nothing was used', () => {
  const m = mod('m1');
  const fresh = [{ kind: 'new-session', cwd: '/x' }];
  assert.equal(preselect([m, pane('b1', 'idle', 'A')], fresh, {}), m);
  assert.equal(preselect([m, pane('b1', 'idle', 'A')], fresh, { 'rex:b1': 1 }).kind, 'rex-pane');
});

test('newSessionTargets lists a mod cwd first and takes sessionId from rexSessionId', () => {
  const m = mod('m1', { cwd: '/p/mod', rexSessionId: S2, rexBlock: 'b9' });
  const panes = [modAsPane(m), inS('b1', S1, '/p/a')];
  assert.equal(modAsPane(m).sessionId, S2);
  const out = newSessionTargets({ panes, sessions, recent: { 'rex:b9': 5 } });
  assert.deepEqual(cwds(out), ['/p/mod', '/p/a']);
  assert.deepEqual(
    out.map((t) => t.sessionId),
    [S2, S2],
  );
});

test('mod texts say the pick is a message from the plugin and never claim it was typed by the user', () => {
  assert.equal(MOD_NOTE, 'Arrives in Claude Code as a message from the pick-and-pass plugin.');
  assert.equal(modQueuedText('Plan tool'), 'Queued in Plan tool. It will run when Claude finishes its current turn.');
  for (const text of [MOD_NOTE, modQueuedText('x')]) assert.doesNotMatch(text, /typed|your own|as you/i);
});

test('opt-d: sessionOptions keeps only listed, non-empty values', () => {
  const { sessionOptions, MODELS, EFFORTS } = createRequire(import.meta.url)('../../extension/lib/targets.js');
  assert.deepEqual(sessionOptions('', ''), {});
  assert.deepEqual(sessionOptions('sonnet', 'low'), { model: 'sonnet', effort: 'low' });
  assert.deepEqual(sessionOptions('opus[1m]', ''), { model: 'opus[1m]' });
  for (const bad of ['opus; rm -rf ~', '--dangerously-skip-permissions', '\x1b[201~', undefined, 7]) {
    assert.deepEqual(sessionOptions(bad, bad), {});
  }
  assert.equal(MODELS.length, 8);
  assert.equal(EFFORTS.length, 5);
});

test('optionText: label, folder, session and state, as the prompt list shows them', () => {
  const pane = { kind: 'rex-pane', title: 'Plan tool', cwd: '/Users/x/p', session: 'main' };
  assert.equal(optionText(pane, '/Users/x'), 'Plan tool — ~/p · main');
  assert.equal(optionText({ ...pane, state: 'working' }, '/Users/x'), 'Plan tool — ~/p · main · working');
  assert.equal(optionText({ ...pane, state: 'blocked' }, ''), 'Plan tool — /Users/x/p · main · waiting for you');
  assert.equal(optionText({ kind: 'mod', cwd: '/Users/x/q' }, '/Users/x'), 'q — ~/q');
});

test('pickTerminal keeps saved when listed, else falls back to the first or empty string', () => {
  const list = [
    { id: 'rex', name: 'Rex' },
    { id: 'tmux', name: 'tmux' },
  ];
  assert.equal(pickTerminal(list, 'tmux'), 'tmux');
  assert.equal(pickTerminal(list, 'kitty'), 'rex');
  assert.equal(pickTerminal(list, ''), 'rex');
  assert.equal(pickTerminal(list, undefined), 'rex');
  assert.equal(pickTerminal([], 'tmux'), '');
});

test('terminalsText lists found terminal names or explains none found', () => {
  assert.equal(
    terminalsText([
      { id: 'rex', name: 'Rex' },
      { id: 'tmux', name: 'tmux' },
    ]),
    'Found: Rex, tmux.',
  );
  assert.equal(terminalsText([]), 'No terminal found. Install one (or Rex), then run "just install" again.');
});

test('fp-d: isTempPath filters OS temp roots out of auto-suggested newSessionTargets', () => {
  assert.equal(isTempPath('/private/var/folders/t2/abc/T/p2c-smoke-1'), true);
  assert.equal(isTempPath('/var/folders/t2/abc/T/x'), true);
  assert.equal(isTempPath('C:\\Users\\me\\AppData\\Local\\Temp\\foo'), true);
  assert.equal(isTempPath('/Users/me/proj'), false);
  const out = newSessionTargets({
    panes: [
      pane('b1', 'idle', 'temp', '/private/var/folders/t2/abc/T/smoke'),
      pane('b2', 'idle', 'app', '/Users/me/proj'),
    ],
    sessions: [],
    recent: {},
  });
  assert.deepEqual(
    out.map((t) => t.cwd),
    ['/Users/me/proj'],
  );
});

test('ag-ui-unit: pickAgent, agentsText, per-agent sessionOptions and non-Claude Rex pane prefix', () => {
  const list = [
    { id: 'claude', name: 'Claude Code' },
    { id: 'codex', name: 'Codex' },
    { id: 'agy', name: 'Antigravity' },
  ];
  assert.equal(pickAgent(list, 'codex'), 'codex');
  assert.equal(pickAgent(list, 'missing'), 'claude');
  assert.equal(pickAgent([], ''), 'claude');
  assert.equal(agentsText(list), 'Found: Claude Code, Codex, Antigravity.');
  assert.match(agentsText([]), /No coding agent CLI found/);
  assert.deepEqual(sessionOptions('gpt-5.3-codex', 'xhigh', ['gpt-5.3-codex'], ['low', 'xhigh']), {
    model: 'gpt-5.3-codex',
    effort: 'xhigh',
  });
  assert.deepEqual(sessionOptions('sonnet', 'max', ['gpt-5.3-codex'], ['low', 'xhigh']), {});
  assert.equal(
    optionText({ ...pane('b1', 'idle', 'api', '/work/api'), agent: 'codex' }, ''),
    'Codex · api — /work/api',
  );
  assert.equal(
    optionText({ ...pane('b2', 'idle', 'web', '/work/web'), agent: 'agy' }, ''),
    'Antigravity · web — /work/web',
  );
});
