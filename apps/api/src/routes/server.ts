/** The server card (CONTRACTS §15). */
import { Hono } from 'hono';
import { COPY_FORMAT } from '../copy.js';
import type { AppEnv, RouteDeps } from '../app.js';
import { can, isMember, localIdPrefix, privateLayers, TEAM_ID_PREFIX } from '../auth.js';
import { NO_VIEW } from '../db.js';
import { badRequest, conflict } from '../errors.js';
import { identityOf, proofText } from '../identity.js';
import { waiting } from './edits.js';
import { hasOwner } from '../signin/accounts.js';
import { needsTemplate } from '../templates/index.js';
import { FORMATS } from '../vocab.js';

export const SERVER_PATH = '/v0/server';
export const PROOF_PATH = '/v0/server/proof';

export function serverRoutes(deps: RouteDeps) {
  const { config, db, vocab, settings } = deps;
  const app = new Hono<AppEnv>();
  const identity = identityOf(db);

  app.get(SERVER_PATH, async (c) => {
    const p = c.get('principal');
    const { kinds, names } = await vocab.get();
    const s = await settings.get();
    const canRead = s.access === 'public' || isMember(p);
    const you: Record<string, unknown> = { role: p.role, can_read: canRead, can: can(p, s.writes) };
    if (p.role === 'user') {
      const [account] = await db.withView(NO_VIEW, (tx) => tx<{ name: string | null; avatar: string | null }[]>`select name, avatar from account where id = ${p.viewer}`);
      you.id = p.viewer;
      you.name = account?.name ?? null;
      you.avatar = account?.avatar ?? null;
      you.graph_role = p.graphRole;
      you.layers = await privateLayers(db, p);
      if (p.app) you.app = p.app;
      if (p.asTeam) you.seeing = 'team';
      else you.local_ids = localIdPrefix(p.viewer!);
      if (can(p, s.writes).team) you.team_ids = TEAM_ID_PREFIX;
      you.spaces = p.app ? [] : [...(can(p, s.writes).team ? ['team'] : []), ...(p.asTeam ? [] : ['me'])];
    }
    if (can(p, s.writes).review) you.waiting = await db.withView(NO_VIEW, waiting);
    const me = await identity();
    return c.json({
      rebox: 'v0',
      copy: COPY_FORMAT,
      id: me.id,
      key: me.key,
      name: s.name,
      description: s.description,
      licence: s.licence,
      contact: s.contact,
      access: s.access,
      writes: s.writes,
      version: config.version ?? 'dev',
      joining: s.joining,
      sign_in: config.providers.map(({ id, name }) => ({ id, name })),
      ...(config.setupToken && !(await db.withView(NO_VIEW, hasOwner)) ? { setup: true } : {}),
      ...((await needsTemplate(vocab)) ? { needs_template: true } : {}),
      ...(config.movedTo ? { moved_to: config.movedTo } : {}),
      kinds: canRead ? [...kinds].filter((k) => k !== '*') : [],
      field_formats: FORMATS,
      kind_names: canRead ? Object.fromEntries(names) : {},
      you,
    });
  });

  app.get(PROOF_PATH, async (c) => {
    const nonce = c.req.query('nonce') ?? '';
    const origin = c.req.query('origin') ?? '';
    if (!/^[0-9a-f]{32}$/.test(nonce)) throw badRequest('nonce must be 32 hex characters');
    if (!config.origins.includes(origin)) throw conflict(`this server does not answer at ${origin || 'that address'} (REBOX_ORIGINS)`);
    const me = await identity();
    return c.json({ id: me.id, key: me.key, origin, signature: me.sign(proofText(nonce, origin)) });
  });

  return app;
}
