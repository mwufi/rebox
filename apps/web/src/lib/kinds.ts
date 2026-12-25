/**
 * How a kind looks. The five built-in kinds have their own colour and glyph; a server's own kinds
 * (author, book, ...) each borrow the look of a built-in kind that server does not use.
 */
export const BUILT_IN = ['person', 'company', 'launch', 'event', 'place'] as const;
/** Kinds people keep for themselves: every graph has them, and none of them is an entry. */
export const OWN_KINDS: ReadonlySet<string> = new Set(['list', 'graph', 'view']);
export type Look = (typeof BUILT_IN)[number] | 'other';

const isBuiltIn = (k: string): k is (typeof BUILT_IN)[number] => (BUILT_IN as readonly string[]).includes(k);

export function kindLooks(kinds: readonly string[]): Map<string, Look> {
  const free = BUILT_IN.filter((b) => !kinds.includes(b));
  const looks = new Map<string, Look>();
  let next = 0;
  for (const k of kinds) {
    if (isBuiltIn(k)) looks.set(k, k);
    else if (!OWN_KINDS.has(k) && /^[a-z]+$/.test(k)) looks.set(k, free[next++] ?? 'other');
  }
  return looks;
}

export const lookOf = (kind: string, looks: ReadonlyMap<string, Look>): Look => looks.get(kind) ?? (isBuiltIn(kind) ? kind : 'other');

const GLYPH: Record<Look, string> = {
  person: 'border-radius:50%',
  company: 'border-radius:1px',
  launch: 'clip-path:polygon(50% 0,100% 100%,0 100%)',
  event: 'transform:rotate(45deg) scale(0.85)',
  place: 'border-radius:50% 50% 50% 0;transform:rotate(-45deg) scale(0.9)',
  other: '',
};

/** CSS giving each borrowed kind its colour, glyph and picture shape. */
export function kindStyles(looks: ReadonlyMap<string, Look>): string {
  let css = '';
  for (const [kind, look] of looks) {
    if (look === kind || look === 'other') continue;
    css += `[data-kind='${kind}']{--k:var(--k-${look})}`;
    css += `.kind-glyph[data-kind='${kind}']{${GLYPH[look]}}`;
    if (look === 'person') css += `.avatar[data-kind='${kind}']{border-radius:50%}`;
  }
  return css;
}
