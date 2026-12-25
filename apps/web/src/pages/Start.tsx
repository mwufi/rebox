/** /start: the owner of a new graph picks what it is about (CONTRACTS §50). */
import { useState, type FormEvent } from 'react';
import { Navigate } from 'react-router-dom';
import type { Template } from '../api';
import { Skel } from '../components/bits';
import { FullPage } from '../frame/FullPage';
import { useApi, useAsync, useTitle } from '../lib/hooks';
import { serverHref } from '../lib/servers';
import { useSession } from '../lib/session';
import { sentence } from '../lib/signin';
import { Button, Checkbox } from '../ui';

export function StartPage() {
  useTitle('Choose a template');
  const { card, server, loading } = useSession();
  const client = useApi();
  const templates = useAsync('templates', (signal) => client.templates({ signal }));
  const [picked, setPicked] = useState<Template | null>(null);
  const [sample, setSample] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (loading) return <FullPage>{null}</FullPage>;
  if (!card?.needs_template || !card.you.can?.manage) return <Navigate to="/" replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!picked) return;
    setBusy(true);
    setError(null);
    try {
      await client.applyTemplate({ id: picked.id, sample: sample && picked.sample > 0 });
      // A full load, so every page sees the new kinds.
      window.location.assign(serverHref(server.key));
    } catch (err) {
      setError(sentence(err));
      setBusy(false);
    }
  };

  return (
    <FullPage>
      <h1>What is {card.name} about?</h1>
      <form onSubmit={submit}>
        {templates.error && (
          <p className="field-error" role="alert">
            {sentence(templates.error)}
          </p>
        )}
        <fieldset className="templates" aria-busy={templates.loading}>
          <legend className="sr-only">Template</legend>
          {templates.data
            ? templates.data.map((t) => (
                <label key={t.id} className="template">
                  <input type="radio" name="template" value={t.id} checked={picked?.id === t.id} onChange={() => setPicked(t)} />
                  <b>{t.name}</b>
                  <span>{t.description}</span>
                </label>
              ))
            : Array.from({ length: 3 }, (_, i) => <Skel key={i} h={72} />)}
        </fieldset>
        {picked && picked.sample > 0 && (
          <label className="template-sample">
            <Checkbox checked={sample} onChange={setSample} label="Add sample entries" />
            Add {picked.sample} sample entries. You can remove them later.
          </label>
        )}
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <Button type="submit" variant="primary" size="lg" disabled={!picked || busy}>
          Start
        </Button>
      </form>
    </FullPage>
  );
}
