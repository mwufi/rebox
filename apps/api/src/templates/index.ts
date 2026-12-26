/** Starter templates: a vocabulary (db/templates/<id>.sql) and, on request, sample entries. */
import { readFile } from 'node:fs/promises';
import type { RouteDeps } from '../app.js';
import { serverSpace } from '../crm/access.js';
import { applyTemplate as applyTeamTemplate } from '../crm/settings.js';
import { NO_VIEW, type Db } from '../db.js';
import { identityOf } from '../identity.js';
import type { VocabCache } from '../vocab.js';
import { books } from './books.js';
import { community } from './community.js';
import { market } from './market.js';
import { people } from './people.js';
import { research } from './research.js';
import { SAMPLE_LAYER, sampleClaims, type SampleEntry } from './sample.js';
import { venture } from './venture.js';

export interface Template {
  id: string;
  name: string;
  description: string;
  kinds: string[];
  /** The template it adds to. */
  extends?: string;
  /** Who can read and who can write, when this is the graph's first template. */
  access: 'public' | 'private';
  writes: 'open' | 'reviewed' | 'closed';
  /** The pipelines and fields Team starts with, when this is the first template of a members-only graph. */
  team?: string;
  sample: SampleEntry[];
}

export const TEMPLATES: Template[] = [
  {
    id: 'people',
    name: 'People and companies',
    description: 'Who founded, works at and invests in what. For a firm’s deal flow, or a map of a startup scene.',
    kinds: ['person', 'company', 'launch', 'event', 'place'],
    access: 'private',
    writes: 'closed',
    team: 'deal-flow',
    sample: people,
  },
  {
    id: 'venture',
    name: 'Funds and rounds',
    description: 'People and companies, plus funds, funding rounds and who led them. For a firm that follows a market.',
    kinds: ['person', 'company', 'fund', 'round', 'launch', 'event', 'place'],
    extends: 'people',
    access: 'private',
    writes: 'closed',
    team: 'deal-flow',
    sample: venture,
  },
  {
    id: 'market',
    name: 'Companies and products',
    description: 'Funds and rounds, plus what a company is, what it was valued at and what it makes. For a map of a market.',
    kinds: ['person', 'company', 'product', 'fund', 'round', 'launch', 'event', 'place'],
    extends: 'venture',
    access: 'private',
    writes: 'closed',
    team: 'deal-flow',
    sample: market,
  },
  {
    id: 'community',
    name: 'Groups and events',
    description: 'Who belongs to which group, and who came, hosted or spoke. For clubs, meetups and organisers.',
    kinds: ['person', 'group', 'event', 'place'],
    access: 'private',
    writes: 'reviewed',
    sample: community,
  },
  {
    id: 'research',
    name: 'Research papers',
    description: 'Who wrote what, at which lab, and which papers it builds on. For a reading group or a whole area.',
    kinds: ['paper', 'researcher', 'lab', 'area'],
    access: 'public',
    writes: 'reviewed',
    sample: research,
  },
  {
    id: 'books',
    name: 'Authors and books',
    description: 'Connect books and poems through authors, influences, genres and shared themes.',
    kinds: ['author', 'book', 'series', 'genre', 'poem', 'concept'],
    access: 'public',
    writes: 'reviewed',
    sample: books,
  },
  {
    id: 'blank',
    name: 'Blank',
    description: 'Topics and links between them. Add your own kinds and fields.',
    kinds: ['topic'],
    access: 'public',
    writes: 'reviewed',
    sample: [],
  },
];

/** db/ sits at the root of the repository and of the image: four levels above src/templates and dist/templates. */
const SQL_DIR = new URL('../../../../db/templates/', import.meta.url);
const SAMPLE_WORKER = 'sample-connector-000000';

/** Every graph names its entries, so one without `name` has no vocabulary yet. */
export const needsTemplate = async (vocab: VocabCache): Promise<boolean> => !(await vocab.get()).predicates.has('name');

/** A template after the ones it adds to. */
function lineage(t: Template): string[] {
  const base = TEMPLATES.find((x) => x.id === t.extends);
  return base ? [...lineage(base), t.id] : [t.id];
}

/**
 * Adds a template's kinds and fields. The first template of a graph also sets who can write, and who
 * can read unless the owner has said so already, and gives a members-only graph its first pipelines.
 * On a graph in use all of that stays as it is.
 */
export async function applyTemplate(deps: RouteDeps, t: Template, withSample: boolean, actor: string) {
  const { db, vocab, writer, settings } = deps;
  const first = await needsTemplate(vocab);
  const parts = lineage(t);
  const sql = await Promise.all(parts.map((id) => readFile(new URL(`${id}.sql`, SQL_DIR), 'utf8')));
  await db.withView(NO_VIEW, async (tx) => {
    for (const part of sql) await tx.unsafe(part);
    await tx`insert into template (id) select unnest(${parts}::text[]) on conflict do nothing`;
    if (first) await tx`update graph_setting set access = coalesce(access, ${t.access}), writes = ${t.writes}, updated_at = now(), updated_by = ${actor}`;
    if (withSample) {
      await tx`
        insert into worker (id, kind, source, owner, trust, layers, description)
        values (${SAMPLE_WORKER}, 'connector', 'sample', 'rebox', 0.1, ${[SAMPLE_LAYER]}, 'Sample entries that came with a template')
        on conflict (id) do nothing`;
    }
  });
  vocab.invalidate();
  settings.invalidate();
  if (first && t.team && (await settings.get()).access === 'private') {
    const [space, v] = [serverSpace(await identityOf(db)(), actor), await vocab.get()];
    await db.withView(space.view, (tx) => applyTeamTemplate(tx, space, v, { template: t.team }));
  }
  if (!withSample || t.sample.length === 0) return { sample_facts: 0 };
  const { written } = await writer.write({ layer: SAMPLE_LAYER, worker: SAMPLE_WORKER, claims: sampleClaims(t.sample) });
  return { sample_facts: written };
}

/**
 * Deletes the sample entries. One that somebody has added a fact, a note or a link to stays, with
 * its sample facts, because deleting an entry deletes everything anyone wrote about it.
 */
export async function removeSample(db: Db) {
  const layers = await db.withView(NO_VIEW, (tx) => tx<{ id: string }[]>`select id from layer`);
  return db.withView({ visible: layers.map((l) => l.id), writable: [SAMPLE_LAYER] }, async (tx) => {
    const removed = await tx`
      delete from entity e
      where e.home_layer = ${SAMPLE_LAYER} and e.merged_into is null
        and not exists (select 1 from claim c where c.subject = e.id and c.layer_id <> ${SAMPLE_LAYER})
        and not exists (select 1 from claim c where c.object_id = e.id and c.layer_id <> ${SAMPLE_LAYER})
        and not exists (select 1 from entity m where m.merged_into = e.id)
        and not exists (select 1 from crm_record r where r.entity_id = e.id)`;
    const [left] = await tx<{ n: number }[]>`select count(*)::int as n from entity where home_layer = ${SAMPLE_LAYER}`;
    return { removed: removed.count, kept: left!.n };
  });
}
