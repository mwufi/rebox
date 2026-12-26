/** A person's own calendar: its private link, what the team sees of it, and who they met. */
import { useState, type FormEvent } from 'react';
import type { Connection, Share } from '../../api';
import { displayName, plural, relativeTime } from '../../lib/format';
import { useApi } from '../../lib/hooks';
import { useLoad } from '../../lib/load';
import { sentence } from '../../lib/signin';
import { Button, Dialog, Input, Labeled, Select, toast } from '../../ui';

const SHARES: { value: Share; label: string; says: string }[] = [
  { value: 'when', label: 'Who and when', says: 'The team sees that you met someone, and when. Titles stay with you.' },
  { value: 'title', label: 'Titles too', says: 'The team also sees what each meeting was called.' },
  { value: 'me', label: 'Only me', says: 'Nobody else sees any of it.' },
];
const FIRST = 6;

function useBusy() {
  const [busy, setBusy] = useState(false);
  const run = async (what: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await what();
    } catch (err) {
      toast(sentence(err), { tone: 'error' });
    }
    setBusy(false);
  };
  return { busy, run };
}

function Connect({ onDone }: { onDone: () => Promise<unknown> }) {
  const client = useApi();
  const { busy, run } = useBusy();
  const [link, setLink] = useState('');
  const [share, setShare] = useState<Share>('when');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const made = await client.connect(link.trim(), share);
      await onDone();
      toast(`Connected. ${plural(made.meetings, 'meeting')} read.`);
    });
  };
  return (
    <form className="settings-connect" onSubmit={submit}>
      <Labeled label="Your calendar’s private link">
        {(id) => <Input id={id} type="url" autoComplete="off" placeholder="https://calendar.google.com/calendar/ical/…/basic.ics" value={link} onChange={(e) => setLink(e.target.value)} />}
      </Labeled>
      <p className="muted small">In Google Calendar on a computer: Settings, your calendar, Integrate calendar, Secret address in iCal format.</p>
      <fieldset className="shares">
        <legend>Who sees your meetings</legend>
        {SHARES.map((s) => (
          <label key={s.value} className="template">
            <input type="radio" name="share" value={s.value} checked={share === s.value} onChange={() => setShare(s.value)} />
            <b>{s.label}</b>
            <span>{s.says}</span>
          </label>
        ))}
      </fieldset>
      <p className="muted small">Events marked private are never read. Whoever runs this server can read its database.</p>
      <Button type="submit" variant="primary" disabled={busy || !link.trim()}>
        {busy ? 'Reading your calendar…' : 'Connect'}
      </Button>
    </form>
  );
}

function Met({ connection }: { connection: Connection }) {
  const client = useApi();
  const { busy, run } = useBusy();
  const { data, reload } = useLoad((c, signal) => c.met(connection.id, { signal }));
  const [all, setAll] = useState(false);
  if (!data?.people.length) return null;
  const add = (email: string) =>
    run(async () => {
      await client.addMet(connection.id, [email]);
      await reload();
    });
  return (
    <section>
      <h2>People you met who are not in {connection.share === 'me' ? 'Only me' : 'Team'}</h2>
      <ul className="settings-list met">
        {data.people.slice(0, all ? undefined : FIRST).map((x) => {
          const name = (x.entity && displayName(x.entity)) ?? x.name;
          return (
            <li key={x.email}>
              <span className="grow">
                <span className="met-name">{name ?? x.email}</span>
                <span className="muted small">{[name && x.email, plural(x.times, 'meeting'), relativeTime(x.last_at)].filter(Boolean).join(' · ')}</span>
              </span>
              <Button size="sm" disabled={busy} aria-label={`Add ${name ?? x.email}`} onClick={() => void add(x.email)}>
                Add
              </Button>
            </li>
          );
        })}
      </ul>
      {!all && data.people.length > FIRST && (
        <Button size="sm" variant="ghost" onClick={() => setAll(true)}>
          Show all {data.people.length}
        </Button>
      )}
    </section>
  );
}

function Connected({ connection, canShare, onChange }: { connection: Connection; canShare: boolean; onChange: () => Promise<unknown> }) {
  const client = useApi();
  const { busy, run } = useBusy();
  const [asking, setAsking] = useState(false);
  const { id, name, share, error, synced_at } = connection;
  return (
    <>
      <section>
        <h2>{name}</h2>
        <p className={error ? 'settings-problem' : 'muted'}>{error ?? `${plural(connection.meetings, 'meeting')} with others in the last year${synced_at ? ` · read ${relativeTime(synced_at)}` : ''}`}</p>
        {canShare && (
          <>
            <Labeled label="Who sees your meetings">
              {(field) => <Select id={field} label="Who sees your meetings" value={share} options={SHARES.map(({ value, label }) => ({ value, label }))} onChange={(v) => void run(async () => (await client.shareConnection(id, v as Share), onChange()))} />}
            </Labeled>
            <p className="muted small">{SHARES.find((s) => s.value === share)!.says}</p>
          </>
        )}
        <div className="settings-actions">
          {canShare && (
            <Button disabled={busy} onClick={() => void run(async () => (await client.syncConnection(id), onChange()))}>
              Read it again now
            </Button>
          )}
          <Button disabled={busy} onClick={() => setAsking(true)}>
            Disconnect
          </Button>
        </div>
      </section>
      {canShare && <Met key={`${share}${synced_at}`} connection={connection} />}
      <Dialog
        open={asking}
        onOpenChange={setAsking}
        title={`Disconnect ${name}?`}
        actions={
          <Button variant="danger" disabled={busy} onClick={() => void run(async () => (await client.disconnect(id), setAsking(false), onChange()))}>
            Disconnect
          </Button>
        }
      >
        Its meetings disappear, for the team too. People you added stay.
      </Dialog>
    </>
  );
}

export function CalendarSettings({ connections, canShare, reload }: { connections: Connection[]; canShare: boolean; reload: () => Promise<unknown> }) {
  const [more, setMore] = useState(false);
  const done = async () => {
    setMore(false);
    await reload();
  };
  return (
    <div className="settings-body">
      {connections.map((c) => (
        <Connected key={c.id} connection={c} canShare={canShare} onChange={reload} />
      ))}
      {canShare &&
        (connections.length === 0 ? (
          <section>
            <h2>Connect your calendar</h2>
            <p className="muted">See when each of you last met someone, and who knows them, without writing it down.</p>
            <Connect onDone={done} />
          </section>
        ) : more ? (
          <Connect onDone={done} />
        ) : (
          <div>
            <Button onClick={() => setMore(true)}>
              Connect another calendar
            </Button>
          </div>
        ))}
    </div>
  );
}
