// The files whose contents never leave the agent's answer for the Agents window: env files,
// credentials, keys and certificates. The full log on the Mac keeps everything as it came.
/**
 * A secret file's name, after a start, a space, a quote, `=`, `*` or a slash. `keyFiles`: `*.key`
 * without a folder counts too (a command's argument or a path field), not in output, where
 * `event.key` is code. Bare `credentials` counts only as a file (`credentials.json`, `.aws/credentials`).
 */
function secretFile(keyFiles: boolean): RegExp {
  const names = [
    String.raw`\.env(?:\.[\w.*-]{1,40}|\*)?`,
    String.raw`[\w.*-]{0,60}credentials\.[\w*]{1,10}`,
    String.raw`(?<=/)credentials`,
    String.raw`[\w.*-]{0,60}secrets?\.[\w*]{1,10}`,
    String.raw`secrets?(?=/)`,
    String.raw`id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?`,
    String.raw`\.npmrc|\.netrc|\.pgpass`,
    String.raw`[\w.*-]{1,100}\.(?:pem|p12|pfx|keystore|jks)`,
    keyFiles ? String.raw`[\w.*-]{1,100}\.key` : String.raw`(?<=/)[\w.*-]{1,100}\.key`,
  ];
  return new RegExp(String.raw`(?:^|[/\s'"=*])(?:${names.join('|')})(?=$|[\s'"|;&)<>*:/]|-\d)`, 'im');
}

/** As much as an entry of the feed keeps (feed.ts ENTRY_MAX): all that would be shown is checked. */
const READ_MAX = 512_000;

const SECRET_FILE = secretFile(true);
const SECRET_FILE_IN_OUTPUT = secretFile(false);

/** A command that prints the environment, where secrets often are. */
const ENV_DUMP = /(?:^|[;&|(]\s*|\bsudo\s+)(?:printenv|env|set|export\s+-p|declare\s+-x)\s*(?:$|[|;&)>])/m;

/** The path, or a command's text, names a secret file (or prints the environment). As much is read as an entry keeps. */
export function namesSecretFile(text: string): boolean {
  const t = text.slice(0, READ_MAX);
  return SECRET_FILE.test(t) || ENV_DUMP.test(t);
}

/** An example of an env file: it is there to be read, and holds no secret. */
const ENV_EXAMPLE = /(^|\/)\.env\.(?:example|sample|template|dist)$/i;

/** Names that count only before files go out to GitHub: there a warning too many costs a look, and one too few a secret. */
const ALSO_SECRET = new RegExp(
  String.raw`(?:^|/)(?:${[
    String.raw`(?!(?:example|sample|template|dist)\.env$)[^/]+\.env`,
    String.raw`\.env-(?!(?:example|sample|template|dist)$)[^/]+`,
    String.raw`\.envrc|\.dev\.vars`,
    String.raw`[^/]*service[-_]?account[^/]*\.json`,
    String.raw`\.git-credentials|\.pypirc|\.htpasswd`,
    String.raw`[^/]+\.p8`,
    String.raw`[^/]*\.tfstate(?:\.[^/]+)?|[^/]*\.tfvars(?:\.json)?`,
  ].join('|')})$`,
  'i',
);

/** Of a repository's files, those whose names say that secrets are in them. */
export const secretPaths = (files: string[]): string[] => files.filter((f) => ALSO_SECRET.test(f) || SECRET_FILE.test(`/${f.replace(ENV_EXAMPLE, '$1example')}`));

/**
 * Some output names a secret file anywhere (grep's `path:line:` and `path-line-`, a listing, a
 * diff header): its contents may be in it, so none of it is shown. As much is read as an entry keeps.
 */
export function mentionsSecretFile(text: string): boolean {
  return SECRET_FILE_IN_OUTPUT.test(text.slice(0, READ_MAX));
}
