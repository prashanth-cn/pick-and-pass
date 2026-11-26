import { rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NAME } from './config.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));

rmSync(join(homedir(), 'Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts', `${NAME}.json`), {
  force: true,
});
rmSync(join(REPO, 'bridge', 'config.json'), { force: true });
rmSync(join(REPO, 'bridge', 'host.sh'), { force: true });
console.log(
  'Removed the native messaging host, bridge/config.json and bridge/host.sh. Picks stay in ~/Library/Caches/pick-to-claude.',
);
