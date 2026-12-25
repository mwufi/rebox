/** Starter templates: a vocabulary (db/templates/<id>.sql) and, on request, sample entries. */
import { readFile } from 'node:fs/promises';
import type { RouteDeps } from '../app.js';
import { serverSpace } from '../crm/access.js';
import { applyTemplate as applyTeamTemplate } from '../crm/settings.js';
import { NO_VIEW, type Db } from '../db.js';
import { identityOf } from '../identity.js';
import type { VocabCache } from '../vocab.js';
import { books } from './books.js';
import { people } from './people.js';
import { SAMPLE_LAYER, sampleClaims, type SampleEntry } from './sample.js';

export interface Template {
  id: string;
  name: string;
  description: string;
  kinds: string[];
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
    id: 'books',
    name: 'Authors and books',
    description: 'Who wrote what, in which series and genre, and who influenced whom. For readers and fan communities.',
    kinds: ['author', 'book', 'series', 'genre'],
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

/**
 * Adds a template's kinds and fields. The first template of a graph also sets who can write, and who
 * can read unless the owner has said so already, and gives a members-only graph its first pipelines.
 * On a graph in use all of that stays as it is.
 */
export async function applyTemplate(deps: RouteDeps, t: Template, withSample: boolean, actor: string) {
  const { db, vocab, writer, settings } = deps;
  const first = await needsTemplate(vocab);
  const sql = await readFile(new URL(`${t.id}.sql`, SQL_DIR), 'utf8');
  await db.withView(NO_VIEW, async (tx) => {
    await tx.unsafe(sql);
    await tx`insert into template (id) values (${t.id}) on conflict do nothing`;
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
