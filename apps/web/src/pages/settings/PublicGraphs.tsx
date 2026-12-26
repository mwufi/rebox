/** /settings/public: the public graphs this one keeps a live copy of, and what was sent back to them (CONTRACTS §28). */
import { useEffect, useState, type FormEvent } from 'react';
import type { SentFacts, Upstream } from '../../api';
import { SentRow } from '../../components/SendTo';
import { hostOf, plural, relativeTime } from '../../lib/format';
import { clearCache, useApi } from '../../lib/hooks';
import { useLoad } from '../../lib/load';
import { useSession } from '../../lib/session';
import { sentence } from '../../lib/signin';
import { Button, Dialog, Input, Labeled, toast } from '../../ui';

/** How often to look while something is under way. */
const SOON = 3_000;

function useSend(done?: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (what: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await what();
      done?.();
    } catch (err) {
      setError(sentence(err));
    }
    setBusy(false);
  };
  return { busy, error, run };
}
const Problem = ({ children }: { children: string | null }) =>
  children && (
    <p className="field-error" role="alert">
      {children}
    </p>
  );

function Follow({ first, onDone }: { first: boolean; onDone: () => void }) {
  const client = useApi();
  const [address, setAddress] = useState('');
  const { busy, error, run } = useSend(onDone);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await client.follow(address.trim());
      setAddress('');
    });
  };
  return (
    <form className="settings-connect" onSubmit={submit}>
      <Labeled label={first ? 'Address of a public graph' : 'Address of another public graph'}>
        {(id) => <Input id={id} inputMode="url" autoComplete="off" spellCheck={false} placeholder="graph.example.com" value={address} onChange={(e) => setAddress(e.target.value)} />}
      </Labeled>
      <Problem>{error}</Problem>
      <Button type="submit" variant={first ? 'primary' : 'default'} disabled={busy || !address.trim()}>
        Follow
      </Button>
    </form>
  );
}

function KeyDialog({ up, onClose, onDone }: { up: Upstream; onClose: () => void; onDone: () => void }) {
  const client = useApi();
  const [key, setKey] = useState('');
  const { busy, error, run } = useSend(() => {
    onDone();
    onClose();
  });
  return (
    <Dialog open onOpenChange={onClose} title={`Send facts to ${up.name}`}>
      <form
        className="edit-form"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => client.setUpstreamKey(up.id, key.trim()));
        }}
      >
        <p>
          On{' '}
          <a className="text-link" href={`${up.address}/settings/apps`} target="_blank" rel="noopener noreferrer">
            {up.name}
          </a>
          , open Settings, Apps, and make a key for another graph. It decides whether what you send is reviewed there first or counts at once.
        </p>
        <Labeled label="Key">{(id) => <Input id={id} autoComplete="off" spellCheck={false} placeholder="rbxc_…" value={key} onChange={(e) => setKey(e.target.value)} />}</Labeled>
        <p className="muted small">Nothing is sent by itself. Stewards here pick facts on an entry’s page.</p>
        <Problem>{error}</Problem>
        <div className="edit-actions">
          <Button type="submit" variant="primary" disabled={busy || !key.trim()}>
            Save key
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

const STATE = (u: Upstream): string => {
  switch (u.state) {
    case 'copying':
      return `Copying it for the first time. ${plural(u.copied, 'entry', 'entries')} so far.`;
    case 'live':
      return 'Up to date. Changes there arrive here within seconds.';
    case 'ending':
      return 'The copy is being taken out.';
    case 'stuck':
      return `Not up to date${u.heard_at ? ` since ${relativeTime(u.heard_at)}` : ''}. It is tried again.`;
  }
};

function One({ up, manage, reload }: { up: Upstream; manage: boolean; reload: () => void }) {
  const client = useApi();
  const [asking, setAsking] = useState<'key' | 'stop' | null>(null);
  const { busy, error, run } = useSend(reload);
  const sent = useLoad((c, signal) => c.sentTo(up.id, {}, { signal }));
  const skipped = up.skipped ?? [];
  const ending = up.state === 'ending';
  return (
    <section aria-label={up.name}>
      <h2>
        {up.name}{' '}
        <a className="muted small text-link" href={up.address} target="_blank" rel="noopener noreferrer">
          {hostOf(up.address)}
        </a>
      </h2>
      <p className={up.state === 'stuck' ? 'settings-problem' : 'muted'}>
        {STATE(up)} {up.error}
      </p>
      {skipped.length > 0 && (
        <p className="muted small">
          Left out, because this graph has {skipped.length === 1 ? 'a field' : 'fields'} of another sort under the same name: {skipped.map((s) => s.id.replace(/_/g, ' ')).join(', ')}.
        </p>
      )}
      {!ending && (
        <p>
          {up.key?.error
            ? `The key for sending facts back does not work any more. ${up.key.error}`
            : up.sends === 'publish'
              ? `Stewards can send facts back${up.key?.name ? ` as ${up.key.name}` : ''}. They count there at once.`
              : up.sends === 'suggest'
                ? `Stewards can send facts back${up.key?.name ? ` as ${up.key.name}` : ''}. A steward there reviews them first.`
                : 'Nothing can be sent back yet.'}
        </p>
      )}
      <Problem>{error}</Problem>
      {manage && !ending && (
        <div className="settings-actions">
          <Button disabled={busy} onClick={() => setAsking('key')}>
            {up.key ? 'Change key' : 'Add a key to send facts back'}
          </Button>
          {up.key && (
            <Button disabled={busy} onClick={() => void run(() => client.setUpstreamKey(up.id, null))}>
              Forget key
            </Button>
          )}
          <Button disabled={busy} onClick={() => setAsking('stop')}>
            Stop following
          </Button>
        </div>
      )}
      <SentList sent={sent.data?.sent ?? []} name={up.name} />
      {asking === 'key' && <KeyDialog up={up} onClose={() => setAsking(null)} onDone={reload} />}
      <Dialog
        open={asking === 'stop'}
        onOpenChange={(open) => !open && setAsking(null)}
        title={`Stop following ${up.name}?`}
        actions={
          <Button
            variant="danger"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await client.unfollow(up.id);
                setAsking(null);
                clearCache();
                toast(`No longer following ${up.name}`);
              })
            }
          >
            Stop following
          </Button>
        }
      >
        Its copy is taken out of this graph. What you and your team said stays, but an entry that only {up.name} described loses its name. What you sent there stays there.
      </Dialog>
    </section>
  );
}

function SentList({ sent, name }: { sent: SentFacts[]; name: string }) {
  if (!sent.length) return null;
  return (
    <>
      <h3>Sent to {name}</h3>
      <ul className="sent-rows" aria-label={`Sent to ${name}`}>
        {sent.map((s) => (
          <SentRow key={s.id} sent={s} entry />
        ))}
      </ul>
    </>
  );
}

export function PublicGraphSettings({ upstreams, reload }: { upstreams: Upstream[]; reload: () => Promise<unknown> }) {
  const manage = !!useSession().card?.you.can?.manage;
  const moving = upstreams.some((u) => u.state === 'copying' || u.state === 'ending');
  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(() => void reload(), SOON);
    return () => clearInterval(timer);
  }, [moving, reload]);
  return (
    <div className="settings-body">
      <section>
        <p className="muted">
          This graph can keep a live copy of a public one. What you and your team add lies on top and stays here. You search only your own server, so the public graph never learns what you look at.
        </p>
      </section>
      {upstreams.map((u) => (
        <One key={u.id} up={u} manage={manage} reload={() => void reload()} />
      ))}
      {manage && (
        <section>
          <Follow first={!upstreams.length} onDone={() => void reload()} />
        </section>
      )}
    </div>
  );
}
