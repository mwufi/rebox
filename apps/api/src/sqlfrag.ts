import type { Tx } from './db.js';

/** Escapes LIKE/ILIKE metacharacters so user text matches literally (default escape char is \). */
export function likeEscape(s: string): string {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`);
}

/**
 * The viewer's visible non-public layers as a text[] (empty for anonymous). Private name lookups
 * use `c.layer_id = any(<this>)` so they hit claim_layer_idx and never scan public claims.
 */
export function privateVisibleLayers(tx: Tx) {
  return tx`array(select id from layer where scope <> 'public' and id = any(rebox_visible()))`;
}
