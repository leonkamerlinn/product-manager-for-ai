// Which variables lead to a database that is not on this Mac: known by their names, and their
// values go nowhere.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { databasesElsewhere, filesOf, namesLocalDatabase, withoutSecrets } from '../runner/databases.ts';
import { tmp } from './support/git.ts';

function folder(files: Record<string, string>): string {
  const dir = tmp('project');
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}
const FAR = 'postgres://shop:hunter2-secret@db.example.com:5432/shop';
const NEAR = 'postgres://shop@localhost:5432/shop';
/** What is named, as `file:name`. */
const named = (files: Record<string, string>, command = 'npm run dev') => databasesElsewhere(folder(files), command).map((e) => `${e.file ?? 'command'}:${e.name ?? '-'}`);
const env = (text: string, command?: string) => named({ '.env': text }, command).map((n) => n.replace('.env:', ''));

test('a variable of an env file that holds the address of a database elsewhere is named', () => {
  assert.deepEqual(env(`PORT=3000\nDATABASE_URL=${FAR}\nNAME=shop`), ['DATABASE_URL']);
  for (const far of [
    'postgresql://db.example.com/shop',
    'postgresql+asyncpg://u:p@10.0.0.5/shop',
    'jdbc:mysql://db.example.com:3306/shop',
    'mariadb://u:p@db.example.com/shop',
    'mongodb+srv://u:p@cluster0.example.net/shop',
    'mongodb://localhost:27017,far.example.com:27017/shop',
    'redis://:p@cache.example.com:6379',
    'rediss://cache.example.com',
    'postgresql:///shop?host=/cloudsql/project:region:name',
    'postgresql://u:p@/shop?host=db.example.com',
    'postgres://u:p/ss@db.example.com/shop',
    'postgres://u:p@db:5432/shop',
    'postgres://localhost:pass@db.example.com/shop',
    'postgres://u:p@localhost.example.com/shop',
    'mysql2://u:p@db.example.com/shop',
    'postgis://u:p@db.example.com/shop',
    'sqlserver://db.example.com:1433;database=shop;user=u',
    'host=db.example.com port=5432 dbname=shop user=u',
    'Server=tcp:db.example.com,1433;Database=shop;User Id=u',
    'u:p@tcp(db.example.com:3306)/shop?parseTime=true',
  ])
    assert.deepEqual(env(`A=${far}`), ['A'], far);
  assert.deepEqual(named({}, 'export DSN="host=db.example.com user=u"; npm run dev'), ['command:DSN']);
});

test('one on this Mac is not', () => {
  for (const near of [
    NEAR,
    'postgresql+psycopg://u:p@127.0.0.1:5433/shop',
    'postgres://u:p@[::1]:5432/shop',
    'postgres://u:p@0.0.0.0/shop',
    'mysql://u:p@host.docker.internal/shop',
    'postgresql:///shop',
    'postgresql:///shop?host=/var/run/postgresql',
    'postgresql://%2Ftmp/shop',
    'mongodb://db.localhost/shop',
    'redis://localhost',
    'https://db.example.com',
    'mysql2://u:p@127.0.0.1/shop',
    'sqlserver://localhost:1433;database=shop;user=u',
    'host=localhost port=5432 dbname=shop user=u',
    'host=/var/run/postgresql dbname=shop',
    'Server=tcp:localhost,1433;Database=shop;User Id=u',
    'u:p@tcp(127.0.0.1:3306)/shop',
    'u:p@unix(/tmp/mysql.sock)/shop',
    'host=smtp.example.com port=25',
    'file:./dev.db',
    '',
  ])
    assert.deepEqual(env(`A=${near}`), [], near);
});

test('lines are read as env files have them', () => {
  assert.deepEqual(env(`export A="${FAR}" # the real one\n  B = '${FAR}'\nC: ${FAR}\n# D=${FAR}\nE=${NEAR} # was ${FAR}`), ['A', 'B', 'C']);
  // A host in another variable of the file, and one that nobody gives.
  assert.deepEqual(env('H=localhost\nA=postgres://u:p@${H}:5432/x\nF=db.example.com\nB=postgres://u:p@$F/x\nC=postgres://u:p@${NOWHERE}/x\nD=postgres://u:p@${NOWHERE:-localhost}/x'), ['B', 'C']);
  // A value that refers to itself ends.
  assert.deepEqual(env('A=postgres://${A}/x'), ['A']);
});

test('a host alone counts under the usual names', () => {
  assert.deepEqual(env('DB_HOST=db.example.com\nPGHOST=10.1.2.3\nAPP_REDIS_HOST=cache.example.com:6379\nMYSQL_HOST=127.0.0.1\nPOSTGRES_HOST=\nMAIL_HOST=smtp.example.com\nHOST=0.0.0.0\nPOSTGRES_SERVER=db.example.com\nDB_SERVER=localhost\nPGHOSTADDR=10.1.2.3\nMAIL_SERVER=smtp.example.com'), ['DB_HOST', 'PGHOST', 'APP_REDIS_HOST', 'POSTGRES_SERVER', 'PGHOSTADDR']);
});

test('every env file of the project is looked at, and not the examples or the packages', () => {
  const line = `DATABASE_URL=${FAR}`;
  const seen = named({
    '.env': line,
    '.env.local': line,
    'apps/api/.env.production': line,
    'config/prod.env': line,
    '.envrc': `export ${line}`,
    'worker/.dev.vars': line,
    '.env.example': line,
    'apps/api/.env.sample': line,
    'example.env': line,
    'README.md': line,
    'node_modules/x/.env': line,
    'apps/web/dist/.env': line,
    '.git/x.env': line,
  });
  assert.deepEqual(seen.map((n) => n.split(':')[0]).sort(), ['.dev.vars', '.env', '.env.local', '.envrc', 'apps/api/.env.production', 'config/prod.env'].map((f) => (f === '.dev.vars' ? 'worker/.dev.vars' : f)).sort());

  const dir = folder({ 'src/a.ts': '', 'node_modules/b/c.js': '', '.next/d.js': '' });
  symlinkSync(join(folder({ secrets: line }), 'secrets'), join(dir, '.env'));
  symlinkSync('..', join(dir, 'src/up'));
  assert.deepEqual(filesOf(dir).sort(), ['.env', 'src/a.ts', 'src/up']);
  assert.deepEqual(databasesElsewhere(dir, '').map((e) => e.name), ['DATABASE_URL'], 'a link to a file elsewhere');
  assert.deepEqual(filesOf(join(dir, 'not-there')), []);
});

test('the command settles a variable for the whole of it, or not at all', () => {
  const file = `DATABASE_URL=${FAR}`;
  const settled = (command: string) => env(file, command).length === 0;
  for (const command of [
    `export DATABASE_URL=${NEAR}\nnpm run migrate\nnpm run dev`,
    `set -e; export PORT=3000 DATABASE_URL="postgresql://$USER@127.0.0.1:5432/shop" X=1; npm run dev`,
    `export DATABASE_URL=\nnpm run dev`,
    `export DATABASE_URL='file:./dev.db' && npm run dev`,
    `DATABASE_URL=${NEAR} npm run dev`,
    `PORT=1 DATABASE_URL="${NEAR}" exec ./node_modules/.bin/concurrently "npm run api" "npm run web" 2>&1`,
    `env DATABASE_URL=${NEAR} \\\n  npm run dev`,
    `cd app && DATABASE_URL=${NEAR} npm run dev`,
    `cd app || exit 1\n# It's the local one.\nPORT=1\nexport DATABASE_URL=${NEAR} # only here\n\nif [ ! -d node_modules ]; then npm ci; fi\nnpm run dev`,
    `set -e && export PORT=1 && export DATABASE_URL=${NEAR} && npm run migrate && npm run dev`,
  ])
    assert.ok(settled(command), command);
  for (const command of [
    'npm run dev',
    `DATABASE_URL=${NEAR} npm run migrate && npm run dev`,
    `npm run migrate; DATABASE_URL=${NEAR} npm run dev`,
    `DATABASE_URL=${NEAR} npm run api & npm run web`,
    `concurrently "DATABASE_URL=${NEAR} npm run api" "npm run web"`,
    `export DATABASE_URL=$(cat url)\nnpm run dev`,
    `export DATABASE_URL="$OTHER"\nnpm run dev`,
    `export DATABASE_URL=${NEAR}\nunset DATABASE_URL\nnpm run dev`,
    `export DATABASE_URL=${NEAR}\nset -a; . ./.env; npm run dev`,
    `export DATABASE_URL=${NEAR}\nsource .env && npm run dev`,
    `export DATABASE_URL=${NEAR}\ndocker run --env-file .env shop`,
    `export NOT_DATABASE_URL=${NEAR}\nnpm run dev`,
    `echo "export DATABASE_URL=${NEAR}"; npm run dev`,
    // Too late, not for all of it, or perhaps not at all.
    `npm run migrate && export DATABASE_URL=${NEAR} && npm run dev`,
    `npm run api & export DATABASE_URL=${NEAR}; npm run web`,
    `export DATABASE_URL=${NEAR} & npm run dev`,
    `export DATABASE_URL=${NEAR} | cat; npm run dev`,
    `[ -f .env ] || export DATABASE_URL=${NEAR}; npm run dev`,
    `cd app || export DATABASE_URL=${NEAR}; npm run dev`,
    `if [ -f .env ]; then export DATABASE_URL=${NEAR}; fi; npm run dev`,
    `(export DATABASE_URL=${NEAR}; npm run migrate) && npm run dev`,
    `(cd app; export DATABASE_URL=${NEAR}); npm run dev`,
    `# export DATABASE_URL=${NEAR}\nnpm run dev`,
    'export DATABASE_URL=`cat url.txt`; npm run dev',
    'export DATABASE_URL=postgres://`cat host.txt`/shop; npm run dev',
    `export DATABASE_URL=${NEAR}\nnpm run migrate\nexport DATABASE_URL="$OTHER"\nnpm run dev`,
  ])
    assert.ok(!settled(command), command);
  assert.deepEqual(env('PGHOST=db.example.com', 'export PGHOST=127.0.0.1; npm run dev'), []);
  assert.deepEqual(env('PGHOST=db.example.com', 'export PGHOST=other.example.com; npm run dev'), ['PGHOST', 'command:PGHOST']);
});

test('an address elsewhere in the command itself is named', () => {
  assert.deepEqual(named({}, `export DATABASE_URL="${FAR}"; npm run dev`), ['command:DATABASE_URL']);
  assert.deepEqual(named({}, `psql ${FAR} -c 'select 1' && npm run dev`), ['command:-']);
  assert.deepEqual(named({}, `concurrently "REDIS_URL=redis://cache.example.com npm run api"`), ['command:REDIS_URL']);
  assert.deepEqual(named({}, `export DATABASE_URL=${NEAR}; npm run dev`), []);
});

test('an answer is known by its file as it was, wherever the copy is', () => {
  const text = `DATABASE_URL=${FAR}\n`;
  const [one] = databasesElsewhere(folder({ '.env': text }), 'npm run dev');
  const [two] = databasesElsewhere(folder({ '.env': text }), 'npm start');
  const [changed] = databasesElsewhere(folder({ '.env': `${text}PORT=1\n` }), 'npm run dev');
  assert.equal(one.id, two.id);
  assert.notEqual(one.id, changed.id);
  const own = (command: string) => databasesElsewhere(folder({}), command)[0].id;
  assert.equal(own(`psql ${FAR}`), own(`psql ${FAR}`));
  assert.notEqual(own(`psql ${FAR}`), own(`psql ${FAR} -c x`));
  assert.doesNotMatch(JSON.stringify([one, databasesElsewhere(folder({}), `psql ${FAR}`)]), /hunter2|example\.com/);
});

test('a database on this Mac in a command', () => {
  for (const command of [`export DATABASE_URL=${NEAR}`, 'createdb shop; npm run dev']) assert.ok(namesLocalDatabase(command), command);
  for (const command of ['npm run dev', `psql ${FAR}`]) assert.ok(!namesLocalDatabase(command), command);
});

test('an output goes without what the env files keep secret', () => {
  const dir = folder({ '.env': `DATABASE_URL=${FAR}\nAPI_KEY=abcdef123456\nNODE_ENV=development\nPIN_TOKEN=1\nPRIVATE_KEY="-----BEGIN-----\nMIIEvQIBADANBgkqhkiG9w0\n-----END-----"\n` });
  const said = withoutSecrets(`Connecting to ${FAR}\nkey abcdef123456 in development, 1 of 11\nMIIEvQIBADANBgkqhkiG9w0\nwith hunter2-secret\nand mysql://root:toor9999@10.0.0.1/x\nlocal postgres://shop:made-up@localhost/shop`, dir, 'export DATABASE_URL=postgres://shop:made-up@localhost/shop; npm run dev');
  assert.doesNotMatch(said, /hunter2|abcdef123456|MIIEvQ|toor9999/);
  assert.match(said, /in development, 1 of 11/);
  assert.match(said, /postgres:\/\/shop:made-up@localhost\/shop/, 'what the command made up for this Mac is needed to mend it');
  assert.equal(withoutSecrets('nothing of it', folder({})), 'nothing of it');
});

test('no value of an env file goes out with an output, whatever its name is', () => {
  const dir = folder({
    '.env': [
      'DATABASE_URL=postgres://shopadmin:p%40ss%2Fword@db.prod.example.com:5432/shop',
      'LOCAL_URL=postgres://me:own-local-pw@localhost/shop',
      'SLACK_WEBHOOK_URL=https://hooks.example.com/services/T0/B0/xyz',
      'LICENSE=ABCD-1234',
      'PIN_CODE=x7k2',
      'DB_PASSWORD=postgres',
      'API_URL=http://localhost:3000',
      'NODE_ENV=production',
      'PORT=5432',
      'DEBUG=true',
      'APP_NAME=storefront',
    ].join('\n'),
  });
  const said = withoutSecrets(
    [
      'getaddrinfo ENOTFOUND db.prod.example.com',
      'password authentication failed for user "shopadmin"',
      'tried p@ss/word and p%40ss%2Fword and own-local-pw',
      'POST https://hooks.example.com/services/T0/B0/xyz',
      'licence ABCD-1234, pin x7k2, not in x7k2x',
      'postgres: role "postgres" does not exist, production, true',
      'connect ECONNREFUSED http://localhost:3000 and 127.0.0.1:5432',
      'storefront starts',
    ].join('\n'),
    dir,
    'export APP=storefront; npm run dev',
  );
  assert.doesNotMatch(said, /db\.prod|example\.com|shopadmin|p@ss|p%40ss|own-local-pw|services\/T0|ABCD-1234|pin x7k2/);
  // What everybody knows, what is only this Mac, and what the command says itself is needed to mend it.
  assert.match(said, /postgres: role "postgres" does not exist, production, true\nconnect ECONNREFUSED http:\/\/localhost:3000 and 127\.0\.0\.1:5432\nstorefront starts/);
  assert.match(said, /not in x7k2x/);
});

test('an env file that is a pipe is not waited for', () => {
  const dir = folder({ 'a.env': `DATABASE_URL=${FAR}` });
  execFileSync('mkfifo', [join(dir, '.env')]);
  // In a process of its own: one that waits for a pipe answers nobody.
  const said = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', `import { databasesElsewhere } from ${JSON.stringify(new URL('../runner/databases.ts', import.meta.url).href)}; console.log(databasesElsewhere(${JSON.stringify(dir)}, '').map((e) => e.file).join())`], { timeout: 5000, encoding: 'utf8' });
  assert.equal(said.trim(), 'a.env');
});
