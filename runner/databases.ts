// Which variables of a project lead to a database that is not on this Mac. They are known by their
// names: what they hold is looked at here and goes nowhere. It knows the usual addresses, not every
// way to reach a server.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** `file`: in the project's folder; null for the command itself. `name`: null for an address that no variable holds. `id` is another one when the file, or the command, is. */
export interface Elsewhere {
  file: string | null;
  name: string | null;
  id: string;
}

/** Packages, builds and git's own: nobody keeps the project's settings there. */
const NOT_OURS = new Set(['node_modules', '.git', 'dist', 'build', '.venv', 'venv', 'vendor', 'target', '.next', '.turbo', '__pycache__']);
const MOST = 50_000;

/** Every file in the folder, the ones near its top first. */
export function filesOf(folder: string): string[] {
  const files: string[] = [];
  const dirs = [''];
  for (let dir = dirs.shift(); dir !== undefined && files.length < MOST; dir = dirs.shift()) {
    let entries;
    try {
      entries = readdirSync(join(folder, dir), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const path = dir ? `${dir}/${e.name}` : e.name;
      // A link is a file here, and its folder is not gone into: it may lead round in a circle.
      if (!e.isDirectory()) files.push(path);
      else if (!NOT_OURS.has(e.name)) dirs.push(path);
    }
  }
  return files;
}

const ENV_FILE = /(?:^|\/)(?:\.env(?:\.[^/]+)?|[^/]+\.env|\.envrc|\.dev\.vars)$/;
const EXAMPLE = /(?:^|[./])(?:example|sample|template|dist)(?:\.env)?$/i;

interface Variable {
  name: string;
  value: string;
}

const LINE = /^[ \t]*(?:export[ \t]+)?([A-Za-z_][\w.-]*)[ \t]*[=:][ \t]*(?:"((?:[^"\\]|\\[\s\S])*)"|'([^']*)'|([^\r\n]*))/gm;

/** The variables of an env file; `${OTHER}` in one is what the same file says of it, when it does. */
function variablesOf(text: string): Variable[] {
  const found = [...text.matchAll(LINE)].map(([, name, double, single, bare]) => ({ name, value: double ?? single ?? bare.replace(/(?:^|\s)#.*$/, '').trim() }));
  const by = new Map(found.map((v) => [v.name, v.value]));
  const whole = (value: string, depth: number): string =>
    depth === 0 ? value : value.replace(/\$(?:\{(\w+)(?::?-([^}]*))?\}|(\w+))/g, (as, braced, otherwise, plain) => {
      const its = by.get(braced ?? plain) || otherwise;
      return its === undefined ? as : whole(its, depth - 1);
    });
  return found.map((v) => ({ name: v.name, value: whole(v.value, 4) }));
}

function envFiles(folder: string): { file: string; text: string; variables: Variable[] }[] {
  return filesOf(folder)
    .filter((f) => ENV_FILE.test(f) && !EXAMPLE.test(f))
    .flatMap((file) => {
      try {
        const text = readFileSync(join(folder, file), 'utf8');
        return [{ file, text, variables: variablesOf(text) }];
      } catch {
        return [];
      }
    });
}

const ADDRESS = /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb|rediss?)(?:\+[\w.-]+)?:\/\/([^\s"'`<>\\]*)/gi;
const HOST_NAME = /(?:^|_)(?:DB|DATABASE|PG|POSTGRES(?:QL)?|MYSQL|MARIADB|MONGO(?:DB)?|REDIS)_?HOST(?:NAME)?$/i;

/** Whether a host is this Mac. One that is not known here (`$HOST`) is not. */
function isHere(host: string): boolean {
  let name = host;
  try {
    name = decodeURIComponent(host);
  } catch {
    // As it is.
  }
  // The proxy of a database at Google has its socket on this Mac, and the database elsewhere.
  if (name.startsWith('/')) return !name.startsWith('/cloudsql');
  name = name.toLowerCase().replace(/^\[([^\]]*)\](?::\d+)?$/, '$1').replace(/^([^:]*):\d+$/, '$1');
  return /^(?:|localhost|.+\.localhost|127(?:\.\d+){3}|::1|0\.0\.0\.0|host\.docker\.internal)$/.test(name);
}

/** What follows `://` in a database's address, up to its end. */
function leadsHere(rest: string): boolean {
  const cut = rest.search(/[?#]/);
  const place = cut < 0 ? rest : rest.slice(0, cut);
  const hosts = place.slice(place.lastIndexOf('@') + 1).split('/')[0].split(',');
  const asked = cut < 0 ? [] : [...rest.slice(cut).matchAll(/[?&]host(?:addr)?=([^&#]*)/gi)].map((m) => m[1]);
  return [...hosts, ...asked].every(isHere);
}

/** True when the value leads to a database elsewhere, false when it leads to one here, null when it is no such address. */
function elsewhere({ name, value }: Variable): boolean | null {
  const found = [...value.matchAll(ADDRESS)];
  if (found.length) return !found.every((m) => leadsHere(m[1]));
  return HOST_NAME.test(name) ? !value.split(',').every((h) => isHere(h.trim())) : null;
}

// ---------- the command ----------

const VALUE = String.raw`(?:"(?:[^"\\]|\\.)*"|'[^']*'|\\.|[^\s;&|"'\\()<>])*`;
const ASSIGNED = new RegExp(String.raw`([A-Za-z_]\w*)=(${VALUE})`, 'y');
const unquoted = (value: string) => value.replace(/"((?:[^"\\]|\\.)*)"|'([^']*)'|\\(.)/g, (_all, double, single, plain) => double ?? single ?? plain);

/** The variables given at `at`, one after the other, and where they end. */
function assigned(command: string, at: number): { variables: Variable[]; end: number } {
  const variables: Variable[] = [];
  for (;;) {
    at += /^[ \t]*/.exec(command.slice(at))![0].length;
    ASSIGNED.lastIndex = at;
    const m = ASSIGNED.exec(command);
    if (!m) return { variables, end: at };
    at = ASSIGNED.lastIndex;
    // What a command prints is not known here.
    variables.push({ name: m[1], value: unquoted(m[2]) + (command[at] === '(' ? '$(' : '') });
    if (command[at] === '(') return { variables, end: at };
  }
}

/** The command's steps, each with where it begins. What is in quotes is one word. */
function stepsOf(command: string): { text: string; at: number }[] {
  const plain = command.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, (q) => 'q'.repeat(q.length)).replace(/\d*[<>]&\d*|&>/g, (r) => 'r'.repeat(r.length));
  const steps: { text: string; at: number }[] = [];
  let at = 0;
  for (const cut of [...plain.matchAll(/&&|\|\||[;&|\n]/g), null]) {
    const end = cut ? cut.index : plain.length;
    const lead = /^[\s({]*(?:(?:then|do|else)\s+)?/.exec(plain.slice(at, end))![0].length;
    if (plain.slice(at + lead, end).trim()) steps.push({ text: plain.slice(at + lead, end), at: at + lead });
    at = cut ? cut.index + cut[0].length : end;
  }
  return steps;
}

/** The variables that hold for all the command starts, whatever the env files say. */
function settledBy(command: string): Set<string> {
  const steps = stepsOf(command);
  // Read once more, an env file has the last word.
  if (steps.some((s) => /^(?:source|\.)\s|--env-file/.test(s.text))) return new Set();
  const exported = steps.filter((s) => /^export\s/.test(s.text)).flatMap((s) => assigned(command, s.at + 'export'.length).variables);
  const work = steps.filter((s) => !/^(?:export|cd|set)\s/.test(s.text));
  const [only] = work;
  const before = work.length === 1 ? assigned(command, only.at + /^(?:env\s+)?/.exec(only.text)![0].length).variables : [];
  const dropped = steps.flatMap((s) => (/^unset\s/.test(s.text) ? s.text.split(/\s+/).slice(1) : []));
  const given = [...exported, ...before];
  const holds = (v: Variable) => elsewhere(v) === false || (elsewhere(v) === null && !v.value.includes('$'));
  return new Set(given.map((v) => v.name).filter((name) => !dropped.includes(name) && given.every((v) => v.name !== name || holds(v))));
}

const mark = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);
const oneLine = (command: string) => command.replace(/\\\n/g, '  ');

/** What leads to a database that is not on this Mac when the command runs in the folder. */
export function databasesElsewhere(folder: string, command: string): Elsewhere[] {
  const found = new Map<string, Elsewhere>();
  const add = (file: string | null, name: string | null, text: string) => {
    const id = `${file ?? ''}:${name ?? ''}:${mark(text)}`;
    found.set(id, { file, name, id });
  };
  const line = oneLine(command);
  const settled = settledBy(line);
  for (const { file, text, variables } of envFiles(folder)) for (const v of variables) if (elsewhere(v) && !settled.has(v.name)) add(file, v.name, text);
  for (const m of line.matchAll(ADDRESS)) if (!leadsHere(m[1])) add(null, /([A-Za-z_]\w*)=["']?(?:jdbc:)?$/.exec(line.slice(0, m.index))?.[1] ?? null, command);
  for (const m of line.matchAll(new RegExp(ASSIGNED.source, 'g'))) {
    const v = { name: m[1], value: unquoted(m[2]) };
    if (HOST_NAME.test(v.name) && elsewhere(v)) add(null, v.name, command);
  }
  return [...found.values()];
}

/** The command uses a database on this Mac. */
export const namesLocalDatabase = (command: string): boolean => /\bcreatedb\b/.test(command) || [...command.matchAll(ADDRESS)].some((m) => leadsHere(m[1]));

const SECRET_NAME = /KEY|SECRET|TOKEN|PASS|PWD|CREDENTIAL|PRIVATE|AUTH|SALT|DSN/i;

/** A command's output, without the passwords of addresses elsewhere and without what the folder's env files keep under names like KEY, SECRET, TOKEN and PASSWORD. */
export function withoutSecrets(text: string, folder: string): string {
  const secrets = new Set<string>();
  const keep = (value: string) => {
    // A key of many lines may come in pieces.
    for (const part of value.split(/\r?\n|\\n/)) if (part.trim().length >= 6) secrets.add(part.trim());
  };
  for (const { variables } of envFiles(folder))
    for (const v of variables) {
      if (SECRET_NAME.test(v.name) || elsewhere(v)) keep(v.value);
      if (elsewhere(v)) for (const m of v.value.matchAll(/:\/\/[^\s:@]*:([^\s@]+)@/g)) keep(m[1]);
    }
  let said = text;
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) said = said.replaceAll(secret, '…');
  return said.replace(/(\w:\/\/)([^\s"'@/]*:[^\s"'@]*@)([^\s"'/?#]*)/g, (all, scheme, _who, host) => (isHere(host) ? all : `${scheme}…@${host}`));
}
