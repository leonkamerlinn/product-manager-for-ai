// Where things are on this Mac. scripts/bundle.sh writes it into the app: an app started from the
// Finder has no PATH and no checkout of its own. Started from the checkout, it is worked out here.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Program } from './runner.ts';

export interface Where {
  home: string;
  program: Program | null;
  /** ripgrep. */
  rg: string;
}

export function where(o: { packaged: boolean; resources: string; app: string }): Where {
  const home = (built?: string) => process.env.PLANDESK_HOME?.trim() || built || join(homedir(), '.plandesk');
  if (o.packaged) {
    const said = JSON.parse(readFileSync(join(o.resources, 'where.json'), 'utf8')) as Program & { home?: string };
    process.env.PATH = said.path;
    return { home: home(said.home), program: { node: said.node, script: said.script, path: said.path }, rg: join(o.resources, 'rg') };
  }
  const script = join(o.app, '../../runner/index.ts');
  return {
    home: home(),
    program: existsSync(script) ? { node: process.env.PLANDESK_NODE || 'node', script, path: process.env.PATH ?? '' } : null,
    rg: join(o.app, `node_modules/@vscode/ripgrep-${process.platform}-${process.arch}/bin/rg`),
  };
}
