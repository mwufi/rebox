import type { Tx } from '../db.js';
import { conflict } from '../errors.js';
import { MEMBER_LIMITS } from '../writer.js';
import type { Space } from './access.js';

const TABLES = [
  'crm_import', 'crm_import_change', 'crm_record', 'crm_pipeline', 'crm_stage', 'crm_card', 'crm_field', 'crm_value', 'crm_link',
  'crm_note', 'crm_note_entry', 'crm_task', 'crm_task_entry', 'crm_tie', 'crm_event',
];
/** Roughly what a row costs beyond its own bytes: its header and index entries. */
const ROW_BYTES = 200;

/** A 409 when a member's own space is full. Asked before a write that adds something, so one request may go over. */
export async function checkRoom(tx: Tx, s: Space): Promise<void> {
  if (s.actor.team) return;
  const sizes = TABLES.map((name) => tx`select sum(${ROW_BYTES} + pg_column_size(t.*)) as bytes from ${tx(name)} t where layer_id = ${s.layer}`);
  const [used] = await tx<{ bytes: number }[]>`
    select coalesce(sum(bytes), 0)::float8 as bytes from (${sizes.reduce((all, one) => tx`${all} union all ${one}`)}) x`;
  if (used!.bytes >= MEMBER_LIMITS.crmBytes) {
    throw conflict(`your own space is full (${Math.round(MEMBER_LIMITS.crmBytes / 1e6)} MB); remove some entries, notes or tasks first`);
  }
}
