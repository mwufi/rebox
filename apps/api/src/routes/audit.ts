/**
 * The security log, for owners (CONTRACTS §53).
 *   GET /v0/admin/log       newest first, a page at a time
 *   GET /v0/admin/log.csv   the same events as one file, oldest first
 */
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, RouteDeps } from '../app.js';
import { ACTIONS } from '../audit.js';
import { requireCan } from '../auth.js';
import { toCsv } from '../crm/csv.js';
import { NO_VIEW, type Tx } from '../db.js';
import { badRequest } from '../errors.js';

const day = z.iso.date().or(z.iso.datetime({ offset: true }));
const filters = {
  actor: z.string().max(200).optional(),
  /** One or more, with commas between. */
  action: z
    .string()
    .transform((v) => v.split(','))
    .pipe(z.array(z.enum(ACTIONS)).min(1))
    .optional(),
  since: day.optional(),
  /** Not included. */
  until: day.optional(),
};
const pageQuery = z.object({ ...filters, before: z.string().regex(/^\d{1,18}$/).optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }).strict();
const fileQuery = z.object(filters).strict();
const FILE_PAGE = 5000;

interface Row {
  id: string;
  at: Date;
  action: string;
  actor: string | null;
  actor_name: string | null;
  target: string | null;
  target_name: string | null;
  address: string | null;
  request_id: string | null;
  detail: Record<string, unknown>;
}

type Filters = z.infer<typeof fileQuery>;
const matching = (tx: Tx, f: Filters) => tx`
  ${f.actor ? tx`and l.actor = ${f.actor}` : tx``} ${f.action ? tx`and l.action = any(${f.action}::text[])` : tx``}
  ${f.since ? tx`and l.at >= ${f.since}` : tx``} ${f.until ? tx`and l.at < ${f.until}` : tx``}`;
const events = (tx: Tx) => tx`
  select l.id::text as id, l.at, l.action, l.actor, a.name as actor_name, l.target, l.address, l.request_id, l.detail,
         case when l.action like 'account.%' then t.name end as target_name
  from security_log l left join account a on a.id = l.actor left join account t on t.id = l.target`;

export function auditRoutes({ audit, db }: RouteDeps) {
  const app = new Hono<AppEnv>();
  const parse = <T extends z.ZodType>(schema: T, query: unknown): z.output<T> => {
    const r = schema.safeParse(query);
    if (!r.success) throw badRequest(r.error.issues.map((i) => [i.path.join('.'), i.message].filter(Boolean).join(': ')).join('; '));
    return r.data;
  };

  app.get('/v0/admin/log', async (c) => {
    requireCan(c.get('principal'), 'manage');
    const q = parse(pageQuery, c.req.query());
    const rows = await db.withView(NO_VIEW, (tx) => tx<Row[]>`
      ${events(tx)} where ${q.before ? tx`l.id < ${q.before}` : tx`true`} ${matching(tx, q)} order by l.id desc limit ${q.limit + 1}`);
    const page = rows.slice(0, q.limit);
    return c.json({
      events: page.map(({ actor_name, target_name, ...r }) => ({
        ...r,
        id: Number(r.id),
        at: r.at.toISOString(),
        actor: r.actor && { id: r.actor, name: actor_name },
        target: r.target && { id: r.target, name: target_name },
      })),
      next: rows.length > q.limit ? Number(page.at(-1)!.id) : null,
    });
  });

  app.get('/v0/admin/log.csv', async (c) => {
    requireCan(c.get('principal'), 'manage');
    const q = parse(fileQuery, c.req.query());
    const lines: unknown[][] = [['Number', 'Time (UTC)', 'Action', 'Who', 'Name', 'What', 'Address', 'Request', 'Details']];
    await db.withView(NO_VIEW, async (tx) => {
      await audit.record(tx, c, { action: 'log.exported', detail: q });
      for (let after = '0'; ; ) {
        const rows = await tx<Row[]>`${events(tx)} where l.id > ${after} ${matching(tx, q)} order by l.id limit ${FILE_PAGE}`;
        for (const r of rows) lines.push([r.id, r.at.toISOString(), r.action, r.actor, r.actor_name, r.target, r.address, r.request_id, JSON.stringify(r.detail)]);
        if (rows.length < FILE_PAGE) break;
        after = rows.at(-1)!.id;
      }
    });
    return c.body(toCsv(lines), 200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="security-log.csv"' });
  });

  return app;
}
