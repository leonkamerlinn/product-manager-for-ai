// Known shapes of secrets, blanked out of what the runner sends Plan desk for the task page (the
// agent's feed and the git view). The full log stays on the Mac as it came.
const SHAPES: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[redacted]'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]'],
  [/\bsk-[A-Za-z0-9_-]{8,}/g, '[redacted]'],
  [/\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{20,}/g, '[redacted]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, '[redacted]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[redacted]'],
  // A value after password=, token: and the like (the name and how it is written are kept).
  [/\b(password|passwd|pwd|token|secret|api[_-]?key)(\s*[=:]\s*)(["']?)[^\s"'&,;]+/gi, '$1$2$3[redacted]'],
];

export function redact(text: string): string {
  let out = text;
  for (const [shape, by] of SHAPES) out = out.replace(shape, by);
  return out;
}
