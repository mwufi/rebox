/** The first visit to a space, and "New pipeline" later: pick what it is for. */
import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { kindLabel } from '../lib/format';
import { useTitle } from '../lib/hooks';
import { useKinds } from '../lib/session';
import { Button, ButtonLink, EmptyState, Input, Select, SpaceIcon } from '../ui';
import type { Layout } from './client';
import { attempt, spacePath, useCrm } from './space';

export function StartPage() {
  const { crm, space, templates, pipelines, can_manage } = useCrm();
  const kinds = useKinds(['company', 'person']);
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [kind, setKind] = useState(kinds.includes('company') ? 'company' : (kinds[0] ?? ''));
  const [layout, setLayout] = useState<Layout>('board');
  const [busy, setBusy] = useState(false);
  useTitle('Start a pipeline');

  const use = async (make: () => Promise<{ id?: string } | undefined>) => {
    setBusy(true);
    const made = await attempt(make);
    setBusy(false);
    if (made) navigate(spacePath(space, made.id ? `/p/${made.id}` : '/settings'));
  };
  const template = (id: string) =>
    use(async () => {
      const had = new Set(pipelines.map((p) => p.id));
      const after = await crm.applyTemplate(id);
      return { id: after.pipelines.find((p) => !had.has(p.id))?.id };
    });
  const blank = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) void use(async () => (layout === 'list' ? (await crm.addShortlist({ name, kind })).pipeline : crm.addPipeline({ name, kind })));
  };

  const own = space === 'team' && (
    <ButtonLink variant="ghost" to={spacePath('me', '/start')}>
      Start one only you see
    </ButtonLink>
  );
  if (!can_manage) {
    return (
      <EmptyState title="No pipelines yet" action={own}>
        A steward of this graph sets up the team’s pipelines. You can already keep notes and tasks on any entry.
      </EmptyState>
    );
  }
  return (
    <div className="crm-start">
      <h1>{pipelines.length ? 'New pipeline' : 'What do you want to keep track of?'}</h1>
      <p className="crm-who">
        <SpaceIcon space={space} />
        {space === 'team' ? 'Only your team sees what you put here.' : 'Only you see what you put here.'}
      </p>
      <ul className="crm-templates">
        {templates.map((t) => (
          <li key={t.id}>
            <button type="button" disabled={busy} onClick={() => void template(t.id)}>
              <strong>{t.name}</strong>
              <span>{t.description}</span>
            </button>
          </li>
        ))}
      </ul>
      <form className="crm-blank" onSubmit={blank}>
        <Input aria-label="Pipeline name" placeholder="Or name your own" value={name} onChange={(e) => setName(e.target.value)} />
        <Select label="What goes through it" value={kind} onChange={setKind} options={kinds.map((k) => ({ value: k, label: kindLabel(k) }))} />
        <Select label="Shown as" value={layout} onChange={(v) => setLayout(v as Layout)} options={[{ value: 'board', label: 'Board' }, { value: 'list', label: 'Shortlist' }]} />
        <Button type="submit" disabled={busy || !name.trim()}>
          Create
        </Button>
      </form>
      <ButtonLink variant="ghost" to={spacePath(space, '/import')}>
        Bring a spreadsheet instead
      </ButtonLink>
      {own}
    </div>
  );
}
