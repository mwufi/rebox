/**
 * Questions that people fill in, from the template files installed here (docs/TEMPLATES.md).
 *   GET  /v0/questions                          the installed ones
 *   POST /v0/questions/fill                     values in, a body of POST /v0/graph out
 *   POST /v0/questions/draft                    a sentence in, a question to look at out
 *   GET  /v0/question-templates/:id             a template as a file for another graph
 *   POST /v0/admin/question-templates/preview   what installing a file would do
 *   POST /v0/admin/question-templates           installs it, as previewed
 */
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, RouteDeps } from '../app.js';
import { actorId, readView, requireCan } from '../auth.js';
import { parse } from '../crm/util.js';
import { NO_VIEW } from '../db.js';
import { draftQuestion, MAX_ASK } from '../drafts/draft.js';
import { ApiError, badRequest, notFound } from '../errors.js';
import { asBlock, bindQuestion } from '../templates/bind.js';
import { exportTemplate } from '../templates/export.js';
import { installed, installedOne, installTemplate, previewTemplate, questionIssues, refused, revisionOf } from '../templates/install.js';

const file = z.unknown().refine((v) => v !== undefined, 'is needed');
const previewBody = z.object({ template: file }).strict();
const installBody = z.object({ template: file, basis: z.string().max(100) }).strict();
const fillBody = z.object({ template: z.string().max(63), question: z.string().max(63), revision: z.string().max(100), values: z.record(z.string(), z.unknown()) }).strict();
const draftBody = z.object({ text: z.string().trim().min(1).max(MAX_ASK) }).strict();

export function questionRoutes({ audit, db, vocab }: RouteDeps) {
  const app = new Hono<AppEnv>();
  const json = (c: { req: { json(): Promise<unknown> } }) =>
    c.req.json().catch(() => {
      throw badRequest('body must be JSON');
    });

  app.get('/v0/questions', async (c) => {
    const [templates, words] = [await db.withView(NO_VIEW, installed), await vocab.get()];
    return c.json({
      templates: templates.map((t) => {
        const issues = questionIssues(t, words);
        return {
          id: t.id,
          name: t.name,
          ...(t.description === undefined ? {} : { description: t.description }),
          questions: t.questions.map((q) => ({ revision: revisionOf(q), ...q, ...(issues.get(q.id)!.length ? { issues: issues.get(q.id) } : {}) })),
        };
      }),
    });
  });

  app.post('/v0/questions/fill', async (c) => {
    const body = parse(fillBody, await json(c));
    const template = await db.withView(NO_VIEW, (tx) => installedOne(tx, body.template));
    const question = template?.questions.find((q) => q.id === body.question);
    if (!question) throw notFound('this graph does not have that question');
    const revision = revisionOf(question);
    if (revision !== body.revision) throw new ApiError(409, 'other_revision', 'this question has changed since', undefined, { revision });
    const filled = bindQuestion(question, body.values, await vocab.get());
    if (!filled.ok) throw refused('invalid_values', filled.issues);
    return c.json({ request: filled.request, block: asBlock(question, filled.request) });
  });

  app.post('/v0/questions/draft', async (c) => {
    const { text } = parse(draftBody, await json(c));
    const [view, words] = [await readView(db, c.get('principal')), await vocab.get()];
    return c.json(await db.withView(view, async (tx) => draftQuestion(tx, text, await installed(tx), words)));
  });

  app.get('/v0/question-templates/:id', async (c) => {
    const template = await db.withView(NO_VIEW, (tx) => installedOne(tx, c.req.param('id')));
    if (!template) throw notFound('this graph does not have that template');
    return c.json(exportTemplate(template, await vocab.get()));
  });

  app.post('/v0/admin/question-templates/preview', async (c) => {
    requireCan(c.get('principal'), 'vocabulary');
    const { template } = parse(previewBody, await json(c));
    return c.json(await db.withView(NO_VIEW, async (tx) => (await previewTemplate(tx, template)).preview));
  });

  app.post('/v0/admin/question-templates', async (c) => {
    const p = c.get('principal');
    requireCan(p, 'vocabulary');
    const body = parse(installBody, await json(c));
    const { state } = await db.withView(NO_VIEW, async (tx) => {
      const done = await installTemplate(tx, body.template, body.basis, actorId(p));
      const { kinds, predicates } = done.added;
      if (kinds.length || predicates.length) {
        await audit.record(tx, c, { action: 'vocabulary.changed', detail: { ...(kinds.length ? { kinds } : {}), ...(predicates.length ? { fields: predicates } : {}) } });
      }
      if (done.state !== 'installed') {
        await audit.record(tx, c, { action: 'question_template.installed', target: done.template.id, detail: { questions: done.template.questions.map((q) => q.id), changed: done.state === 'changed' } });
      }
      return done;
    });
    vocab.invalidate();
    return c.json({ state });
  });

  return app;
}
