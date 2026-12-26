/** Grouping of an entity view's facts for the entity page. Pure; tested in test/facts.test.ts. */
import type { EntityRef, EntityView, Fact, Predicate } from '../api';
import { edgeProps, kindLabel } from './format';

/** Attributes shown in the header strip, in this order (when present). */
export const KEY_ATTRS = ['description', 'headline', 'website', 'domain', 'yc_batch', 'founded_year'] as const;

/** Never shown as rows: `name` is the title. */
const HIDDEN = new Set(['name']);

export interface FactGroup {
  predicate: string;
  label: string;
  facts: Fact[];
  /** Edges in the group, including any the view did not carry (S13 counts); else facts.length. */
  total: number;
  /** The server stopped counting at `total`: there are more. */
  capped: boolean;
}

export interface GroupedFacts {
  /** Key attributes for the header, in KEY_ATTRS order. */
  key: FactGroup[];
  /** Remaining attributes (identity handles, counts, location, ...), by label. */
  attributes: FactGroup[];
  /** Outgoing edges grouped by predicate. */
  outgoing: FactGroup[];
  /** Incoming edges grouped by predicate. */
  incoming: FactGroup[];
  /** Total number of facts (excluding the name), counting edges the view did not carry. */
  total: number;
}

export type PredicateIndex = ReadonlyMap<string, Predicate>;

export function labelOf(predicate: string, preds?: PredicateIndex): string {
  const l = preds?.get(predicate)?.meta.label;
  if (l) return l;
  const s = predicate.replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Incoming labels read from the other side: "founded" on a company reads "Founded by". */
const INCOMING_LABELS: Record<string, string> = {
  worked_at: 'People',
  founded: 'Founded by',
  ceo_of: 'CEO',
  invested_in: 'Investors',
  posted: 'Posted by',
  launched: 'Launched by',
  based_in: 'Based here',
  attended: 'Attendees',
  acquired: 'Acquired by',
  follows: 'Followers',
  knows: 'Known by',
  emailed: 'Emailed by',
};

/** Without a label of its own the other side is named by who is on it: "wrote" on a book reads "Authors". */
export function incomingLabel(predicate: string, preds?: PredicateIndex): string {
  const p = preds?.get(predicate);
  const known = p?.meta.inverse ?? INCOMING_LABELS[predicate];
  if (known) return known;
  const from = p?.subject_kinds ?? [];
  const s = from.length === 1 && from[0] !== p?.object_kind ? kindLabel(from[0]!) : `${labelOf(predicate, preds)} by`;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Edge facts sort current first (no end date), then by most recent start, then by name. */
export function compareEdges(a: Fact, b: Fact, side: 'object' | 'subject'): number {
  const open = (f: Fact) => !f.valid_to && (f.value as { status?: string } | null)?.status !== 'past' ? 0 : 1;
  const openA = open(a);
  const openB = open(b);
  if (openA !== openB) return openA - openB;
  const fa = a.valid_from ?? '';
  const fb = b.valid_from ?? '';
  if (fa !== fb) return fa < fb ? 1 : -1;
  const na = (a[side]?.name ?? a[side]?.id ?? '').toLowerCase();
  const nb = (b[side]?.name ?? b[side]?.id ?? '').toLowerCase();
  return na < nb ? -1 : na > nb ? 1 : 0;
}

/** Where the server stops counting edges (CONTRACTS §6). */
const MAX_EDGE_COUNT = 10_000;

const isEdgeFact = (f: Fact) => f.object !== null;

function group(facts: Fact[], label: (p: string) => string, counts?: Record<string, number>, capped: string[] = []): FactGroup[] {
  const by = new Map<string, Fact[]>();
  for (const f of facts) {
    const list = by.get(f.predicate);
    if (list) list.push(f);
    else by.set(f.predicate, [f]);
  }
  return [...by.entries()].map(([predicate, list]) => ({
    predicate,
    label: label(predicate),
    facts: list,
    total: Math.max(list.length, counts?.[predicate] ?? 0),
    // Named without a direction, so only a total at the server's limit is the one that stopped.
    capped: capped.includes(predicate) && (counts?.[predicate] ?? 0) >= MAX_EDGE_COUNT,
  }));
}

/**
 * Edge counts per direction and predicate. The entity view carries only the first edges of each
 * predicate plus `facts_counts` / `incoming_counts` (S13); views without counts carry every edge.
 */
export function edgeCounts(view: Pick<EntityView, 'facts' | 'incoming' | 'facts_counts' | 'incoming_counts'>) {
  const tally = (facts: Fact[], counts?: Record<string, number>) => {
    const m: Record<string, number> = {};
    for (const f of facts) m[f.predicate] = (m[f.predicate] ?? 0) + 1;
    for (const [p, n] of Object.entries(counts ?? {})) m[p] = Math.max(m[p] ?? 0, n);
    return m;
  };
  return { out: tally(view.facts.filter(isEdgeFact), view.facts_counts), in: tally(view.incoming, view.incoming_counts) };
}

/** Total edges in both directions, including those the view did not carry. */
export function edgeTotal(view: Pick<EntityView, 'facts' | 'incoming' | 'facts_counts' | 'incoming_counts'>): number {
  const c = edgeCounts(view);
  return [...Object.values(c.out), ...Object.values(c.in)].reduce((a, b) => a + b, 0);
}


/** Larger edge groups first (they say most about the entity), then by label. */
const bySizeThenLabel = (a: FactGroup, b: FactGroup) => b.total - a.total || a.label.localeCompare(b.label);

export function groupFacts(
  view: Pick<EntityView, 'facts' | 'incoming' | 'facts_counts' | 'incoming_counts' | 'counts_capped'>,
  preds?: PredicateIndex,
): GroupedFacts {
  const shown = (f: Fact) => !preds?.get(f.predicate)?.meta.hidden;
  const visible = view.facts.filter((f) => !HIDDEN.has(f.predicate) && shown(f));
  const attrs = visible.filter((f) => !isEdgeFact(f));
  const edges = visible.filter(isEdgeFact);
  const label = (p: string) => labelOf(p, preds);

  const keySet = new Set<string>(KEY_ATTRS);
  const key = group(
    attrs.filter((f) => keySet.has(f.predicate)),
    label,
  ).sort((a, b) => KEY_ATTRS.indexOf(a.predicate as never) - KEY_ATTRS.indexOf(b.predicate as never));
  const attributes = group(
    attrs.filter((f) => !keySet.has(f.predicate)),
    label,
  ).sort((a, b) => a.label.localeCompare(b.label));

  const outgoing = group(edges, label, view.facts_counts, view.counts_capped)
    .map((g) => ({ ...g, facts: [...g.facts].sort((a, b) => compareEdges(a, b, 'object')) }))
    .sort(bySizeThenLabel);
  const incoming = group(view.incoming.filter(shown), (p) => incomingLabel(p, preds), view.incoming_counts, view.counts_capped)
    .map((g) => ({ ...g, facts: [...g.facts].sort((a, b) => compareEdges(a, b, 'subject')) }))
    .sort(bySizeThenLabel);

  const sum = (gs: FactGroup[]) => gs.reduce((n, g) => n + g.total, 0);
  return { key, attributes, outgoing, incoming, total: visible.length - edges.length + sum(outgoing) + sum(incoming) };
}

/** Distinct sources contributing to a view (for the provenance summary). */
export function sourcesOf(view: Pick<EntityView, 'facts' | 'incoming'>): { source: string; layer: string; n: number }[] {
  const by = new Map<string, { source: string; layer: string; n: number }>();
  for (const f of [...view.facts, ...view.incoming]) {
    const cur = by.get(f.layer);
    if (cur) cur.n += 1;
    else by.set(f.layer, { source: f.source, layer: f.layer, n: 1 });
  }
  return [...by.values()].sort((a, b) => b.n - a.n || a.layer.localeCompare(b.layer));
}

/** What the other entry is to this one, for links into it. */
const ROLES: Record<string, string> = {
  worked_at: 'Worked here',
  founded: 'Founder',
  ceo_of: 'CEO',
  invested_in: 'Investor',
  launched: 'Launched it',
  attended: 'Attended',
  based_in: 'Based here',
};

export function roleOf(predicate: string, preds?: PredicateIndex): string {
  const p = preds?.get(predicate);
  if (p?.meta.inverse) return p.meta.inverse;
  // "Cites" would say the same of both papers.
  const sameKind = p?.object_kind && p.subject_kinds.includes(p.object_kind);
  return ROLES[predicate] ?? (sameKind ? incomingLabel(predicate, preds) : labelOf(predicate, preds));
}

export const periodOf = (f:Fact) => (f.value as { episode?: string } | null)?.episode ?? '';

export interface Tie {
  entity: EntityRef;
  facts: { label: string; fact: Fact }[];
}

/** Entries of one kind that this one is tied to in several ways, each listed once. */
export interface TieGroup {
  kind: string;
  label: string;
  ties: Tie[];
}

export type Section = { group: FactGroup; side: 'object' | 'subject' } | { tied: TieGroup };

/** Groups longer than this stay on their own, with their own paging. */
const SMALL = 12;

/**
 * An entry's links as sections, short ones first. When several short groups lead to the same kind
 * (founders, the CEO and staff are all people) they become one list with each entry once.
 */
export function linkSections(g: Pick<GroupedFacts, 'incoming' | 'outgoing'>, preds?: PredicateIndex): Section[] {
  const all = [...g.incoming.map((group) => ({ group, side: 'subject' as const })), ...g.outgoing.map((group) => ({ group, side: 'object' as const }))];
  const kindOf = ({ group, side }: (typeof all)[number]) => {
    const kinds = new Set(group.facts.map((f) => f[side]!.kind));
    return kinds.size === 1 && group.total === group.facts.length && group.total <= SMALL ? [...kinds][0]! : null;
  };
  const byKind = new Map<string, typeof all>();
  for (const x of all) {
    const kind = kindOf(x);
    if (kind) byKind.set(kind, [...(byKind.get(kind) ?? []), x]);
  }
  const sections: { size: number; section: Section }[] = [];
  for (const x of all) if ((byKind.get(kindOf(x) ?? '')?.length ?? 0) < 2) sections.push({ size: x.group.total, section: x });
  for (const [kind, parts] of byKind) {
    if (parts.length < 2) continue;
    const ties = new Map<string, Tie>();
    for (const { group, side } of parts) {
      for (const fact of group.facts) {
        const entity = fact[side]!;
        const label = side === 'object' ? group.label : roleOf(group.predicate, preds);
        // Independent periods keep separate dates and source controls.
        const key = `${entity.id}|${periodOf(fact)}`;
        const tie = ties.get(key);
        if (tie) tie.facts.push({ label, fact });
        else ties.set(key, { entity, facts: [{ label, fact }] });
      }
    }
    const label = kindLabel(kind);
    const list = [...ties.values()].sort((a, b) => b.facts.length - a.facts.length);
    sections.push({ size: list.length, section: { tied: { kind, label: label.charAt(0).toUpperCase() + label.slice(1), ties: list } } });
  }
  // Your own lists come after what the graph says.
  const own = (s: Section) => Number('group' in s && s.group.predicate === 'includes');
  return sections.sort((a, b) => own(a.section) - own(b.section) || a.size - b.size).map((x) => x.section);
}

/** How a tied entry relates, in a few words: titles as written, then roles they do not already say. */
export function tieText(tie: Pick<Tie, 'facts'>): string {
  const titles = [...new Set(tie.facts.map((f) => edgeProps(f.fact.value)).filter(Boolean))];
  const said = titles.join(' ').toLowerCase();
  const roles = [...new Set(tie.facts.filter((f) => !edgeProps(f.fact.value)).map((f) => f.label))].filter((r) => !said.includes(r.toLowerCase().replace(/ of$/, '')));
  return [...titles, ...roles].join(' · ');
}
