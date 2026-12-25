// Puts the built app (out/) into "Plan desk.app". Started by bundle.sh.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { flipFuses, FuseV1Options, FuseVersion } from '@electron/fuses';
import { packager } from '@electron/packager';

const here = join(import.meta.dirname, '..');
const checkout = process.argv[2];
const target = `${process.platform}-${process.arch}`;
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const { version } = read(join(checkout, 'package.json')) as { version: string };
const own = read(join(here, 'package.json')) as { name: string; productName: string; main: string };

const staging = mkdtempSync(join(tmpdir(), 'plandesk-bundle-'));
try {
  // Only what the app runs: what was built, and node-pty, which has a part for this Mac.
  const app = join(staging, 'app');
  cpSync(join(here, 'out'), join(app, 'out'), { recursive: true });
  const pty = 'node_modules/node-pty';
  for (const part of ['package.json', 'LICENSE', 'lib', `prebuilds/${target}`]) cpSync(join(here, pty, part), join(app, pty, part), { recursive: true, filter: (path) => !/\.(test\.js|map|pdb)$/.test(path) });
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: own.name, productName: own.productName, version, type: 'module', main: own.main }));

  const beside = join(staging, 'beside');
  mkdirSync(beside);
  const home = process.env.PLANDESK_HOME?.trim();
  writeFileSync(join(beside, 'where.json'), JSON.stringify({ node: process.execPath, script: join(checkout, 'runner/index.ts'), path: process.env.PATH, ...(home ? { home } : {}) }, null, 2));
  cpSync(join(here, `node_modules/@vscode/ripgrep-${target}/bin/rg`), join(beside, 'rg'));

  const [folder] = await packager({
    dir: app,
    out: join(staging, 'made'),
    name: own.productName,
    appBundleId: 'com.plandesk.desktop',
    appCategoryType: 'public.app-category.developer-tools',
    appVersion: version,
    buildVersion: version,
    icon: join(here, 'resources/icon.icns'),
    electronVersion: (read(join(here, 'node_modules/electron/package.json')) as { version: string }).version,
    asar: { unpack: '{**/*.node,**/spawn-helper}' },
    extraResource: [join(beside, 'where.json'), join(beside, 'rg'), join(here, 'resources/trayTemplate.png'), join(here, 'resources/trayTemplate@2x.png')],
    prune: false,
    quiet: true,
  });
  const made = join(folder, `${own.productName}.app`);

  await flipFuses(made, {
    version: FuseVersion.V1,
    strictlyRequireAllFuses: true,
    // The app is not a way to run a script as this app, with its cookie and its Keychain entry.
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.EnableCookieEncryption]: true,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
    [FuseV1Options.LoadBrowserProcessSpecificV8Snapshot]: false,
    [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
    [FuseV1Options.WasmTrapHandlers]: true,
  });
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', made], { stdio: ['ignore', 'ignore', 'pipe'] });
  execFileSync('codesign', ['--verify', '--deep', '--strict', made]);

  const done = join(here, 'build', `${own.productName}.app`);
  rmSync(done, { recursive: true, force: true });
  mkdirSync(join(here, 'build'), { recursive: true });
  // `ditto` keeps a bundle's links and signature as they are.
  execFileSync('ditto', [made, done]);
  console.log(done);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
