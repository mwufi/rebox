/** Sample entries for the templates. Everything goes to the layer public/sample, so it can be removed again. */

export const SAMPLE_LAYER = 'public/sample';

export interface SampleClaim {
  subject: { mint: { id: string; kind: string } };
  predicate: string;
  object?: { mint: { id: string; kind: string } };
  value?: unknown;
  valid_from?: string | null;
  valid_to?: string | null;
  source_ref: string;
}

const slug = (name: string) =>
  name
    .normalize('NFD')
    .toLowerCase()
    .replace(/[’'\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

type Link = string | { to: string; from?: string; until?: string; props?: Record<string, unknown> };
/** One entry: its attributes, and its links as predicate → kind of the other end → names. */
export interface SampleEntry {
  kind: string;
  name: string;
  /** A list is one fact for each value. */
  facts?: Record<string, unknown>;
  links?: Record<string, readonly [kind: string, ...links: Link[]]>;
}

/** An entry can be listed more than once, to say more about it. */
export const sampleCount = (entries: readonly SampleEntry[]) => new Set(entries.map((e) => `${e.kind} ${e.name}`)).size;

export function sampleClaims(entries: readonly SampleEntry[]): SampleClaim[] {
  const ref = (kind: string, name: string) => ({ mint: { id: `rbx:${kind}:sample-${slug(name)}`, kind } });
  const claims: SampleClaim[] = [];
  for (const e of entries) {
    const subject = ref(e.kind, e.name);
    const id = subject.mint.id;
    for (const [predicate, value] of Object.entries({ name: e.name, ...e.facts })) {
      if (Array.isArray(value)) claims.push(...value.map((v: string) => ({ subject, predicate, value: v, source_ref: `sample:${id}:${predicate}:${slug(v)}` })));
      else claims.push({ subject, predicate, value, source_ref: `sample:${id}:${predicate}` });
    }
    for (const [predicate, [kind, ...links]] of Object.entries(e.links ?? {})) {
      for (const link of links as Link[]) {
        const l = typeof link === 'string' ? { to: link } : link;
        claims.push({
          subject,
          predicate,
          object: ref(kind, l.to),
          value: l.props ?? null,
          valid_from: l.from ?? null,
          valid_to: l.until ?? null,
          source_ref: `sample:${id}:${predicate}:${slug(l.to)}:${l.from ?? ''}`,
        });
      }
    }
  }
  return claims;
}
