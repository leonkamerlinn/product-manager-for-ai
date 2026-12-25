// npm does not run the install scripts of the packages by itself everywhere: what this app needs of
// them is done here. Electron's own program is downloaded, and node-pty's helper may be started.
import { chmodSync, existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const modules = join(import.meta.dirname, '../node_modules');
if (!process.env.ELECTRON_SKIP_BINARY_DOWNLOAD) execFileSync(process.execPath, [join(modules, 'electron/install.js')], { stdio: 'inherit' });
const prebuilds = join(modules, 'node-pty/prebuilds');
for (const platform of existsSync(prebuilds) ? readdirSync(prebuilds) : []) {
  const helper = join(prebuilds, platform, 'spawn-helper');
  if (existsSync(helper)) chmodSync(helper, 0o755);
}
