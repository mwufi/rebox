/** Takes secrets out of the few words that leave this machine: titles, branch names and paths. */

const HIDDEN = '[hidden]';

const PATTERNS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*/g, HIDDEN],
  // user:password@ in an address
  [/\b([a-z][a-z0-9+.-]{0,20}:\/\/)[^\s/@]+@/gi, '$1'],
  // Keys with a known shape: Anthropic, OpenAI, Stripe, GitHub, GitLab, Slack, AWS, Google, npm, Rebox, JWT
  [/\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{12,}/g, HIDDEN],
  [/\b(?:gh[pousr]_|github_pat_|glpat-|xox[a-z]-|npm_|rbx[a-z]_)[A-Za-z0-9_.-]{8,}/g, HIDDEN],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{12,}/g, HIDDEN],
  [/\bAIza[A-Za-z0-9_-]{20,}/g, HIDDEN],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]*)?/g, HIDDEN],
  [/\b(bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${HIDDEN}`],
  // password=…, API_KEY: …
  [/((?:password|passwd|secret|token|api[_-]?key|access[_-]?key|credentials?)["']?\s*[=:]\s*["']?)[^\s"']+/gi, `$1${HIDDEN}`],
];

/** A long run of letters and digits mixed together is more likely a key than a word. */
const looksRandom = (s: string) => /\d/.test(s) && /[a-z]/i.test(s);

export function redact(text: string): string {
  let out = text;
  for (const [pattern, to] of PATTERNS) out = out.replace(pattern, to);
  return out.replace(/[A-Za-z0-9+_=]{32,}/g, (s) => (looksRandom(s) ? HIDDEN : s));
}

const LONGEST = 2000;

/** One line of at most `max` characters, without secrets or control characters. Null when nothing is left. */
export function cleanLine(text: unknown, max = 160): string | null {
  if (typeof text !== 'string') return null;
  // Redact before cutting: half a key no longer looks like one. A prompt can be a whole pasted file,
  // so only its beginning is looked at, up to the last whole word.
  const start = text.length > LONGEST ? text.slice(0, LONGEST).replace(/\S*$/, '') : text;
  const line = redact(start).replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim();
  if (!line) return null;
  const chars = [...line];
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : line;
}
