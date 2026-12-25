import { useState, type FormEvent } from 'react';
import type { GraphSettings } from '../../api';
import { useApi } from '../../lib/hooks';
import { useSession } from '../../lib/session';
import { sentence } from '../../lib/signin';
import { Button, Input, Labeled, Select, TextArea, toast } from '../../ui';
import { useLoad } from '../../lib/load';

type Draft = Partial<Pick<GraphSettings, 'name' | 'description' | 'licence' | 'contact' | 'access' | 'writes'>>;

export function GraphSettingsForm() {
  const client = useApi();
  const { refresh } = useSession();
  const { data: saved, error, setData } = useLoad((c, signal) => c.settings({ signal }));
  const [draft, setDraft] = useState<Draft>({});
  const [busy, setBusy] = useState(false);
  if (error) return <p className="settings-error">{error}</p>;
  if (!saved) return null;
  const now = { ...saved, ...draft };
  const changed = (Object.keys(draft) as (keyof Draft)[]).filter((k) => (draft[k] ?? '') !== (saved[k] ?? ''));
  const text = (key: 'name' | 'description' | 'licence' | 'contact') => ({
    value: now[key] ?? '',
    onChange: (e: { target: { value: string } }) => setDraft({ ...draft, [key]: e.target.value }),
  });

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const body = Object.fromEntries(changed.map((k) => [k, typeof draft[k] === 'string' ? draft[k]!.trim() || null : draft[k]]));
      if (body.access === 'private' && saved.joining === 'anyone') body.joining = 'invited';
      setData(await client.saveSettings(body));
      setDraft({});
      refresh();
      toast('Saved');
    } catch (err) {
      toast(sentence(err), { tone: 'error' });
    }
    setBusy(false);
  };

  return (
    <form className="settings-body" onSubmit={save}>
      <Labeled label="Name">{(id) => <Input id={id} maxLength={100} {...text('name')} />}</Labeled>
      <Labeled label="Description">{(id) => <TextArea id={id} rows={2} maxLength={500} {...text('description')} />}</Labeled>
      <Labeled label="Who can read">
        {(id) => (
          <Select
            id={id}
            label="Who can read"
            value={now.access}
            disabled={saved.access_locked}
            onChange={(v) => setDraft({ ...draft, access: v as GraphSettings['access'] })}
            options={[
              { value: 'public', label: 'Everyone' },
              { value: 'private', label: 'Members only' },
            ]}
          />
        )}
      </Labeled>
      <Labeled label="Changes by members">
        {(id) => (
          <Select
            id={id}
            label="Changes by members"
            value={now.writes}
            onChange={(v) => setDraft({ ...draft, writes: v as GraphSettings['writes'] })}
            options={[
              { value: 'reviewed', label: 'Go to a steward first' },
              { value: 'open', label: 'Are published at once' },
              { value: 'closed', label: 'Are not taken' },
            ]}
          />
        )}
      </Labeled>
      <Labeled label="Licence of the data">{(id) => <Input id={id} maxLength={100} placeholder="CC BY-SA 4.0" {...text('licence')} />}</Labeled>
      <Labeled label="Contact, for corrections and removals">{(id) => <Input id={id} maxLength={300} placeholder="hello@example.com" {...text('contact')} />}</Labeled>
      <div>
        <Button type="submit" variant="primary" disabled={busy || changed.length === 0}>
          Save
        </Button>
      </div>
    </form>
  );
}
