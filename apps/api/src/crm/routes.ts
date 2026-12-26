/**
 * The CRM (CONTRACTS §21): `/v0/crm/team/…` for the Team space, `/v0/crm/me/…` for the caller's own.
 * Every route opens the space first, which is the access check; row-level security backs it up.
 */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { AppEnv, RouteDeps } from '../app.js';
import { ownTitles } from '../connect/connections.js';
import type { Tx } from '../db.js';
import { badRequest } from '../errors.js';
import { identityOf } from '../identity.js';
import { openSpace, type Space } from './access.js';
import { addCard, addCards, board, deleteCards, restoreCards, updateCards } from './cards.js';
import { addEntry, entryPanel, entryPatch, patchEntry, reconcile, removeEntries } from './entries.js';
import { editFacts } from './facts.js';
import { exportCsv, exportJson } from './export.js';
import { finishImport, importRows, listImports, preview, startImport, undoImport } from './import.js';
import { addNote, addTask, deleteNote, deleteTask, listActivity, listNotes, listTasks, setTie, updateNote, updateTask } from './notes.js';
import {
  applyTemplate,
  createField,
  createPipeline,
  deleteField,
  deletePipeline,
  formerPeople,
  loadSettings,
  spacePeople,
  updateField,
  updatePipeline,
  updateSpace,
} from './settings.js';
import { createShortlist } from './shortlist.js';
import { TEMPLATES } from './templates.js';
import { checkRoom } from './room.js';
import { matchEntries } from '../match.js';
import { entityIdParam, idParam, logEvents, parse } from './util.js';
import { FIELD_TYPES } from './values.js';

const removeBody = z.object({ ids: z.array(entityIdParam).min(1).max(500) }).strict();
const cardIds = z.object({ ids: z.array(idParam).min(1).max(500) }).strict();

export function crmRoutes({ audit, db, vocab, writer }: RouteDeps) {
  const app = new Hono<AppEnv>();
  type Ctx = Context<AppEnv>;
  const json = (c: Ctx): Promise<unknown> =>
    c.req.json().catch(() => {
      throw badRequest('body must be JSON');
    });
  const identity = identityOf(db);
  /** Whether this request can make the space bigger. */
  const adds = (c: Ctx) => ['POST', 'PATCH', 'PUT'].includes(c.req.method) && !/\/(remove|preview|finish|undo|match)$/.test(c.req.path);
  async function open(c: Ctx): Promise<Space> {
    const s = await openSpace(db, identity, c.get('principal'), c.req.param('space')!);
    if (adds(c)) await db.withView(s.view, (tx) => checkRoom(tx, s));
    return s;
  }
  const id = (c: Ctx) => parse(idParam, c.req.param('id'));
  const entity = (c: Ctx) => parse(entityIdParam, c.req.param('id'));

  /** One transaction in the space. `sync` first follows public entities that replaced the space's own. */
  async function within<T>(c: Ctx, fn: (tx: Tx, s: Space) => Promise<T>, sync = false): Promise<T> {
    const s = await open(c);
    return db.withView(s.view, async (tx) => {
      if (sync) await reconcile(tx, s);
      // What the Team loses for good is in the security log. What is in someone's own space is nobody else's business.
      if (s.id === 'team' && c.req.method === 'DELETE') {
        await audit.record(tx, c, { action: 'team.deleted', target: c.req.param('id'), detail: { what: c.req.path.split('/')[4] } });
      }
      return fn(tx, s);
    });
  }

  app.get('/v0/crm/:space', async (c) => {
    const { kinds } = await vocab.get();
    return c.json(
      await within(
        c,
        async (tx, s) => {
          const people = await spacePeople(tx, s);
          return {
            space: s.id,
            can_manage: s.canManage,
            field_types: FIELD_TYPES,
            ...(await loadSettings(tx, s)),
            has_tasks: (await tx`select 1 from crm_task where layer_id = ${s.layer} limit 1`).length > 0,
            people,
            former_people: await formerPeople(tx, s, people),
            templates: TEMPLATES.filter((t) => t.kinds.every((k) => kinds.has(k))).map(({ id, name, description }) => ({ id, name, description })),
          };
        },
        true,
      ),
    );
  });
  app.patch('/v0/crm/:space', async (c) => {
    const body = await json(c);
    return c.json(await within(c, (tx, s) => updateSpace(tx, s, body)));
  });
  app.post('/v0/crm/:space/templates', async (c) => {
    const [body, v] = [await json(c), await vocab.get()];
    return c.json(await within(c, (tx, s) => applyTemplate(tx, s, v, body)), 201);
  });

  app.post('/v0/crm/:space/fields', async (c) => {
    const [body, v] = [await json(c), await vocab.get()];
    return c.json(await within(c, (tx, s) => createField(tx, s, v, body)), 201);
  });
  app.patch('/v0/crm/:space/fields/:id', async (c) => {
    const body = await json(c);
    return c.json(await within(c, (tx, s) => updateField(tx, s, id(c), body)));
  });
  app.delete('/v0/crm/:space/fields/:id', async (c) => {
    await within(c, (tx, s) => deleteField(tx, s, id(c)));
    return c.json({ deleted: 1 });
  });

  app.post('/v0/crm/:space/pipelines', async (c) => {
    const [body, v] = [await json(c), await vocab.get()];
    return c.json(await within(c, (tx, s) => createPipeline(tx, s, v, body)), 201);
  });
  app.post('/v0/crm/:space/shortlists', async (c) => {
    const [body, v] = [await json(c), await vocab.get()];
    return c.json(await within(c, (tx, s) => createShortlist(tx, s, v, body)), 201);
  });
  app.patch('/v0/crm/:space/pipelines/:id', async (c) => {
    const body = await json(c);
    return c.json(await within(c, (tx, s) => updatePipeline(tx, s, id(c), body)));
  });
  app.delete('/v0/crm/:space/pipelines/:id', async (c) => {
    await within(c, (tx, s) => deletePipeline(tx, s, id(c)));
    return c.json({ deleted: 1 });
  });
  app.get('/v0/crm/:space/pipelines/:id/cards', async (c) => c.json(await within(c, (tx, s) => board(tx, s, id(c), c.req.query()), true)));

  app.post('/v0/crm/:space/pipelines/:id/cards', async (c) => {
    const body = await json(c);
    return c.json(await within(c, (tx, s) => addCard(tx, s, id(c), body)), 201);
  });
  app.post('/v0/crm/:space/pipelines/:id/cards/many', async (c) => {
    const body = await json(c);
    return c.json(await within(c, (tx, s) => addCards(tx, s, id(c), body)), 201);
  });
  app.patch('/v0/crm/:space/cards', async (c) => {
    const body = await json(c);
    return c.json({ cards: await within(c, (tx, s) => updateCards(tx, s, body)) });
  });
  app.post('/v0/crm/:space/cards/remove', async (c) => {
    const body = await json(c);
    return c.json({ deleted: await within(c, (tx, s) => deleteCards(tx, s, parse(cardIds, body).ids)), restorable: true });
  });
  app.post('/v0/crm/:space/cards/restore', async (c) => {
    const body = await json(c);
    return c.json(await within(c, (tx, s) => restoreCards(tx, s, parse(cardIds, body).ids)));
  });

  app.post('/v0/crm/:space/entries', async (c) => {
    const [s, body, v] = [await open(c), await json(c), await vocab.get()];
    const made = await addEntry(db, writer, v, s, body);
    return c.json(made, made.added ? 201 : 200);
  });
  app.post('/v0/crm/:space/edits', async (c) => {
    const [s, body, v] = [await open(c), await json(c), await vocab.get()];
    return c.json(await editFacts(db, writer, v, s, body));
  });
  app.post('/v0/crm/:space/match', async (c) => {
    const [body, v] = [await json(c), await vocab.get()];
    return c.json(await within(c, (tx) => matchEntries(tx, v, body)));
  });
  app.post('/v0/crm/:space/entries/remove', async (c) => {
    const body = await json(c);
    const deleted = await within(c, async (tx, s) => {
      const n = await removeEntries(tx, s, parse(removeBody, body).ids);
      if (n) await logEvents(tx, s, [{ verb: 'removed', data: { entries: n } }]);
      return n;
    });
    return c.json({ deleted });
  });
  app.get('/v0/crm/:space/entries/:id', async (c) => {
    const panel = await within(c, (tx, s) => entryPanel(tx, s, entity(c)), true);
    // Read apart from the space, which never sees what someone keeps to themselves; nor do they, while they see what it sees.
    const { viewer, asTeam } = c.get('principal');
    const own = await ownTitles(db, viewer!, asTeam ? [] : panel.meetings.filter((m) => !m.title).map((m) => m.key));
    return c.json({ ...panel, meetings: panel.meetings.map((m) => ({ ...m, own_title: own.get(m.key) ?? null })) });
  });
  app.patch('/v0/crm/:space/entries/:id', async (c) => {
    const body = await json(c);
    return c.json(
      await within(c, async (tx, s) => {
        await patchEntry(tx, s, entity(c), parse(entryPatch, body));
        return entryPanel(tx, s, entity(c));
      }),
    );
  });
  app.put('/v0/crm/:space/entries/:id/tie', async (c) => {
    const body = await json(c);
    return c.json(
      await within(c, async (tx, s) => {
        await setTie(tx, s, entity(c), body);
        return { known_by: (await entryPanel(tx, s, entity(c))).known_by };
      }),
    );
  });

  app.get('/v0/crm/:space/notes', async (c) => c.json(await within(c, (tx, s) => listNotes(tx, s, c.req.query()))));
  app.post('/v0/crm/:space/notes', async (c) => {
    const body = await json(c);
    return c.json(await within(c, (tx, s) => addNote(tx, s, body)), 201);
  });
  app.patch('/v0/crm/:space/notes/:id', async (c) => {
    const body = await json(c);
    return c.json(await within(c, (tx, s) => updateNote(tx, s, id(c), body)));
  });
  app.delete('/v0/crm/:space/notes/:id', async (c) => {
    await within(c, (tx, s) => deleteNote(tx, s, id(c)));
    return c.json({ deleted: 1 });
  });

  app.get('/v0/crm/:space/tasks', async (c) => c.json(await within(c, (tx, s) => listTasks(tx, s, c.req.query()))));
  app.post('/v0/crm/:space/tasks', async (c) => {
    const body = await json(c);
    return c.json(await within(c, (tx, s) => addTask(tx, s, body)), 201);
  });
  app.patch('/v0/crm/:space/tasks/:id', async (c) => {
    const body = await json(c);
    return c.json(await within(c, (tx, s) => updateTask(tx, s, id(c), body)));
  });
  app.delete('/v0/crm/:space/tasks/:id', async (c) => {
    await within(c, (tx, s) => deleteTask(tx, s, id(c)));
    return c.json({ deleted: 1 });
  });

  app.get('/v0/crm/:space/activity', async (c) => c.json(await within(c, (tx, s) => listActivity(tx, s, c.req.query()))));

  app.get('/v0/crm/:space/imports', async (c) => c.json(await within(c, listImports)));
  app.post('/v0/crm/:space/imports', async (c) => {
    const [body, v] = [await json(c), await vocab.get()];
    return c.json(await within(c, (tx, s) => startImport(tx, s, v, body), true), 201);
  });
  app.post('/v0/crm/:space/imports/preview', async (c) => {
    const [body, v] = [await json(c), await vocab.get()];
    return c.json(await within(c, (tx, s) => preview(tx, s, v, body)));
  });
  app.post('/v0/crm/:space/imports/:id/rows', async (c) => {
    const [s, body, v] = [await open(c), await json(c), await vocab.get()];
    return c.json(await importRows(db, writer, s, v, id(c), body));
  });
  app.post('/v0/crm/:space/imports/:id/finish', async (c) => c.json(await within(c, (tx, s) => finishImport(tx, s, id(c)))));
  app.post('/v0/crm/:space/imports/:id/undo', async (c) => c.json(await within(c, (tx, s) => undoImport(tx, s, id(c)))));

  const exported = async (tx: Tx, s: Space, c: Ctx, detail: Record<string, unknown>) => {
    if (s.id === 'team') await audit.record(tx, c, { action: 'team.exported', detail });
  };
  app.get('/v0/crm/:space/export.csv', async (c) => {
    const v = await vocab.get();
    const { filename, csv } = await within(
      c,
      async (tx, s) => {
        await exported(tx, s, c, { format: 'csv', ...c.req.query() });
        return exportCsv(tx, s, v, c.req.query());
      },
      true,
    );
    return c.body(csv, 200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${filename}"` });
  });
  app.get('/v0/crm/:space/export.json', async (c) =>
    c.json(
      await within(c, async (tx, s) => {
        await exported(tx, s, c, { format: 'json' });
        return exportJson(tx, s);
      }),
    ),
  );

  return app;
}
