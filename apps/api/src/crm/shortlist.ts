/**
 * A shortlist (CONTRACTS §21): a pipeline shown as a list, with outreach stages and one note per entry.
 * It is always made on purpose, from entries the space can see. A person's own list is only read by
 * their client, never changed or linked to, so what they keep to themselves stays there.
 */
import { z } from 'zod';
import type { Tx } from '../db.js';
import { conflict } from '../errors.js';
import type { Vocab } from '../vocab.js';
import { requireManage, type Space } from './access.js';
import { addCards } from './cards.js';
import { createField, createPipeline, getPipeline, loadSettings, type Pipeline } from './settings.js';
import { entityIdParam, label, parse } from './util.js';

const STAGES = [
  { name: 'To contact', color: 'slate' },
  { name: 'Intro asked', color: 'blue' },
  { name: 'Contacted', color: 'teal' },
  { name: 'Meeting', color: 'violet' },
  { name: 'Committed', color: 'green', type: 'won' },
  { name: 'Passed', color: 'red', type: 'lost' },
];
const NOTE: Record<Space['id'], string> = { team: 'Team note', me: 'Note' };

const input = z.object({ name: label(100), kind: z.string(), entities: z.array(entityIdParam).max(500).default([]) }).strict();

/** All of it or none: a list that could not take its entries is not left behind empty. */
export async function createShortlist(tx: Tx, s: Space, vocab: Vocab, body: unknown): Promise<{ pipeline: Pipeline; added: number }> {
  requireManage(s);
  const { name, kind, entities } = parse(input, body);
  if ((await loadSettings(tx, s)).pipelines.some((p) => p.name.toLowerCase() === name.toLowerCase())) throw conflict(`there is already a pipeline called ${name}`);
  const { id } = await createPipeline(tx, s, vocab, { name, kind, layout: 'list', stages: STAGES });
  await createField(tx, s, vocab, { pipeline_id: id, name: NOTE[s.id], type: 'text' });
  const { added } = entities.length ? await addCards(tx, s, id, { entities }) : { added: 0 };
  return { pipeline: await getPipeline(tx, s, id), added };
}
