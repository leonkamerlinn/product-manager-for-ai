// Known shapes of secrets, blanked out of what the runner sends Plan desk for the task page (the
// agent's feed and the git view), and the files whose contents are not sent at all. The full log
// stays on the Mac as it came.
const SHAPES: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[redacted]'],
  // A password in an address: scheme://user:password@host.
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:)[^@\s/]+@/gi, '$1[redacted]@'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]'],
  [/\b(Basic\s+)[A-Za-z0-9+/=]{8,}/g, '$1[redacted]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+/g, '[redacted]'],
  [/\bsk-[A-Za-z0-9_-]{8,}/g, '[redacted]'],
  [/\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}/g, '[redacted]'],
  [/\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{20,}/g, '[redacted]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, '[redacted]'],
  [/\bnpm_[A-Za-z0-9]{30,}/g, '[redacted]'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, '[redacted]'],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, '[redacted]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[redacted]'],
  // Passwords on command lines: curl -u user:password, mysql -ppassword, --password value.
  [/(\s(?:-u|--user)\s+[^\s:'"]{1,100}:)[^\s'"]+/g, '$1[redacted]'],
  [/(\bmysql\w*\b[^\n]{0,200}?\s-p)([^\s'"]+)/g, '$1[redacted]'],
  [/(--(?:password|passwd|pass|token|secret)[= ]\s*)(["']?)[^\s'"]+/gi, '$1$2[redacted]'],
  // A form a browser tool fills: {"name": "Password", "value": "…"}.
  [/("name"\s*:\s*"[^"]{0,40}(?:password|passwd|secret|token)[^"]{0,40}"\s*,\s*"value"\s*:\s*")[^"]*/gi, '$1[redacted]'],
  // `pass` only as the end of a name (db_pass:, pass=), not passed: 4.
  [/((?:\b|[A-Za-z0-9.-]{0,40}[_-])pass)(["']?\s*[=:]\s*)(["']?)[^\s"'&,;]+/gi, '$1$2$3[redacted]'],
  // A value after a name that says it is secret, prefixed or not (DATABASE_PASSWORD=, "apiKey": , token:).
  [
    /([A-Za-z0-9_.-]{0,40}(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|session[_-]?key|signing[_-]?key|encryption[_-]?key|master[_-]?key)[A-Za-z0-9_.-]{0,40})(["']?\s*[=:]\s*)(["']?)[^\s"'&,;]+/gi,
    '$1$2$3[redacted]',
  ],
];

/**
 * The text with the known secret shapes blanked. Give it text already cut to size: the shapes are
 * bounded, but a megabyte still takes a while.
 */
export function redact(text: string): string {
  let out = text;
  for (const [shape, by] of SHAPES) out = out.replace(shape, by);
  return out;
}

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

const SECRET_FILE = secretFile(true);
const SECRET_FILE_IN_OUTPUT = secretFile(false);

/** A command that prints the environment, where secrets often are. */
const ENV_DUMP = /(?:^|[;&|(]\s*|\bsudo\s+)(?:printenv|env|set|export\s+-p|declare\s+-x)\s*(?:$|[|;&)>])/m;

/** The path, or a command's text, names a secret file (or prints the environment). The first 64 KB are read. */
export function namesSecretFile(text: string): boolean {
  const t = text.slice(0, 65_536);
  return SECRET_FILE.test(t) || ENV_DUMP.test(t);
}

/**
 * Some output names a secret file anywhere (grep's `path:line:` and `path-line-`, a listing, a
 * diff header): its contents may be in it, so none of it is sent. The first 64 KB are read.
 */
export function mentionsSecretFile(text: string): boolean {
  return SECRET_FILE_IN_OUTPUT.test(text.slice(0, 65_536));
}
