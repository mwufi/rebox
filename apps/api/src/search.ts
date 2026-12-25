/**
 * Name search (CONTRACTS §2a, §6). Public names come from `search_name` (indexed, no RLS, public
 * layers only), a bounded number per way of matching so a common name stays fast on a large graph;
 * the viewer's private names come from `claim` (RLS-filtered). Matches map to the canonical
 * (un-merged, visible) entity, so merged-away entities never appear. The displayed name is the
 * viewer's folded name; the score is the best-matching name row of the entity.
 */
import type { Frag, Tx } from './db.js';
import { entityRefs } from './entities.js';
import { likeEscape, privateVisibleLayers } from './sqlfrag.js';

export interface SearchHit {
  id: string;
  kind: string;
  name: string | null;
  avatar?: string;
  handle?: 'hn' | 'x';
  score: number;
}

/** Candidates read per way of matching. Only a query matching more names than this is cut short. */
const PER_TIER = 500;
/** Lowest whole-name similarity (0 to 1) offered when nothing matches the query better. */
const LOOSE_MATCH = 0.4;
/** Scripts whose names are often two characters long, too short for the trigram index. */
const SHORT_WORDS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

export async function search(
  tx: Tx,
  q: string,
  opts: { kind?: string | undefined; limit: number },
): Promise<SearchHit[]> {
  const pattern = '%' + likeEscape(q) + '%';
  const kindFilter = opts.kind ? tx`and e.kind = ${opts.kind}` : tx``;
  // The kind is part of the id, so candidates of another kind are left out before the limit.
  const idKind = opts.kind ? tx`and split_part(s.entity_id, ':', 2) = ${opts.kind}` : tx``;
  const tier = (match: Frag) => tx`
    (select s.entity_id, s.name from search_name s
     where ${match} and s.layer_id = any(rebox_visible()) ${idKind} limit ${PER_TIER})`;
  // Each way of matching reads at most PER_TIER names:
  //   1. names that begin with the query, in order, so exact matches always come first;
  //   2. names with a later word that begins with it ("smith" finds John Smith);
  //   3. names that contain it anywhere;
  //   4. names with a similar word (pg_trgm word similarity: tolerates small typos).
  // 3 and 4 need three letters to use the trigram index.
  const tiers = [
    tx`(select s.entity_id, s.name from search_name s
        where lower(s.name) ~>=~ lower(${q}) and lower(s.name) ~<~ (lower(${q}) || chr(1114111))
          and s.layer_id = any(rebox_visible()) ${idKind}
        order by lower(s.name) using ~<~, s.entity_id limit ${PER_TIER})`,
    tier(tx`s.name ilike ${'% ' + likeEscape(q) + '%'}`),
  ];
  if ([...q].length >= 3 || SHORT_WORDS.test(q)) {
    tiers.push(tier(tx`s.name ilike ${pattern}`), tier(tx`${q} <% s.name`));
  }
  // With a limit the planner may prefer reading the whole table until enough rows match, which is
  // very slow for a query that matches little.
  await tx`select set_config('enable_seqscan', 'off', true)`;
  // Rank: exact (case-insensitive) match first, then plain similarity (penalizes extra words, so
  // "stripe" beats "stripe press"), then word similarity.
  const ranked = (publicHits: Frag, privateMatch: Frag) => tx<{ id: string; kind: string; score: number }[]>`
    with hits(entity_id, name) as materialized (
      ${publicHits}
      union
      select c.subject, c.value_text from claim c
      where c.layer_id = any(${privateVisibleLayers(tx)}) and c.predicate = 'name' and not c.retract
        and c.value_text is not null and ${privateMatch}
    ),
    scored as (
      select coalesce((select cn.root from entity_merge cn where cn.member = h.entity_id), h.entity_id) as id,
             max(case when lower(h.name) = lower(${q}) then 1.0 else 0 end
                 + similarity(h.name, ${q}) * 0.7 + word_similarity(${q}, h.name) * 0.3) as score
      from hits h
      group by 1
    )
    select e.id, e.kind, s.score::float8 as score
    from scored s join entity e on e.id = s.id
    where e.merged_into is null ${kindFilter}
    order by s.score desc, e.id
    limit ${opts.limit}`;
  let rows = await ranked(
    tiers.reduce((acc, t) => tx`${acc} union ${t}`),
    tx`(${q} <% c.value_text or c.value_text ilike ${pattern})`,
  );
  if (rows.length === 0 && [...q].length >= 4) {
    // Nothing: compare whole names, which forgives a typo in each word or another word order.
    rows = await ranked(
      tx`(select s.entity_id, s.name from search_name s
          where ${q} % s.name and similarity(s.name, ${q}) >= ${LOOSE_MATCH}
            and s.layer_id = any(rebox_visible()) ${idKind}
          order by similarity(s.name, ${q}) desc, s.entity_id limit ${PER_TIER})`,
      tx`similarity(c.value_text, ${q}) >= ${LOOSE_MATCH}`,
    );
  }
  await tx`select set_config('enable_seqscan', 'on', true)`;
  const refs = await entityRefs(tx, rows.map((r) => r.id));
  return rows.map((r) => {
    const ref = refs.get(r.id);
    return {
      id: r.id,
      kind: r.kind,
      name: ref?.name ?? null,
      ...(ref?.avatar ? { avatar: ref.avatar } : {}),
      ...(ref?.handle ? { handle: ref.handle } : {}),
      score: Math.round(r.score * 1000) / 1000,
    };
  });
}
