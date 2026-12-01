// Started by a terminal window the bridge opened for a new session: node launch.mjs <pickId> <token>. Takes the 0600 launch file from the pick folder, deletes it, and runs claude there with the prompt as one argv element (law L3).
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { claudeUsable } from './claude-bin.mjs';
import { loadConfig } from './config.mjs';
import { LAUNCH_TOKEN, takeLaunch } from './launch-file.mjs';
import { field } from './message.mjs';
import { runAttached as defaultRunAttached } from './run.mjs';
import { promptArg, resolveCwd, sessionFlags } from './session.mjs';
import { pickDir } from './store.mjs';
import { isPickId } from './validate.mjs';

function defaultWaitEnter(ms = 60000) {
  if (!process.stdin.isTTY) return Promise.resolve();
  process.stderr.write('Press Enter to close this window.\n');
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      process.stdin.off('data', done);
      process.stdin.pause();
      resolve();
    };
    const timer = setTimeout(done, ms);
    process.stdin.resume();
    process.stdin.once('data', done);
  });
}

export async function launch(argv, deps = {}) {
  const {
    config = loadConfig(),
    runAttached = defaultRunAttached,
    now = Date.now,
    print = (s) => process.stderr.write(`${s}\n`),
    waitEnter = defaultWaitEnter,
  } = deps;
  const [pickId, token, ...rest] = argv;
  if (rest.length !== 0 || !isPickId(pickId) || !LAUNCH_TOKEN.test(token ?? '')) {
    print('pick-to-claude: the browser extension starts this command; it takes a pick id and a launch token.');
    return 2;
  }
  const fail = async (text) => {
    print(text);
    await waitEnter();
    return 1;
  };
  let data = null;
  try {
    data = takeLaunch(pickDir(config.home, pickId), token, now());
  } catch {
    data = null;
  }
  if (!data) {
    return fail(
      'pick-to-claude: nothing to start. The bridge stopped waiting for this window, or the launch is more than a minute old. Send the pick again from Chrome.',
    );
  }
  let flags;
  try {
    if (typeof data.text !== 'string' || typeof data.cwd !== 'string') throw new Error('invalid');
    flags = sessionFlags({ model: data.model, effort: data.effort });
  } catch {
    return fail('pick-to-claude: the launch file is not valid. Send the pick again from Chrome.');
  }
  if (!claudeUsable(config.bins.claude)) {
    return fail('pick-to-claude: claude not found. Install Claude Code, then run "just install" again.');
  }
  let realCwd;
  try {
    ({ realCwd } = await resolveCwd(data.cwd));
  } catch {
    return fail(`pick-to-claude: folder not found: ${field(data.cwd, 300)}`);
  }
  const ignore = () => {};
  process.on('SIGINT', ignore);
  try {
    const { code } = await runAttached(config.bins.claude, [...flags, promptArg(data.text)], { cwd: realCwd });
    return code;
  } catch (err) {
    return fail(`pick-to-claude: claude could not start: ${field(err.message, 300)}`);
  } finally {
    process.off('SIGINT', ignore);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  launch(process.argv.slice(2)).then(
    (c) => process.exit(c),
    () => process.exit(1),
  );
}
