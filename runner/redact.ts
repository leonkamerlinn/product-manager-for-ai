// Known shapes of secrets, blanked out of what the runner sends Plan desk for the task page (the
// agent's feed and the git view), and the files whose contents are not sent at all. The full log
// stays on the Mac as it came.
const SHAPES: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[redacted]'],
  // A password in an address: scheme://user:password@host.
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:)[^@\s/]+@/gi, '$1[redacted]@'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+/g, '[redacted]'],
  [/\bsk-[A-Za-z0-9_-]{8,}/g, '[redacted]'],
  [/\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}/g, '[redacted]'],
  [/\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{20,}/g, '[redacted]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, '[redacted]'],
  [/\bnpm_[A-Za-z0-9]{30,}/g, '[redacted]'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, '[redacted]'],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, '[redacted]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[redacted]'],
  // A value after a name that says it is secret, prefixed or not (DATABASE_PASSWORD=, "apiKey": , token:).
  [
    /([A-Za-z0-9_.-]{0,40}(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)[A-Za-z0-9_.-]{0,40})(["']?\s*[=:]\s*)(["']?)[^\s"'&,;]+/gi,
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

/** A file whose contents never leave the Mac: env files, credentials, keys and certificates. */
const SECRET_FILE =
  /(?:^|[/\s'"=])(?:\.env(?:\.[\w.-]{1,40})?|[\w.-]{0,60}credentials[\w.-]{0,40}|[\w.-]{0,60}secrets?\.\w{1,10}|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|\.npmrc|\.netrc|\.pgpass|[\w.-]{1,100}\.(?:pem|key|p12|pfx|keystore|jks))(?=$|[\s'"|;&)<>])/i;

/** The path, or a command's text, names a secret file. */
export function namesSecretFile(text: string): boolean {
  return SECRET_FILE.test(text);
}
