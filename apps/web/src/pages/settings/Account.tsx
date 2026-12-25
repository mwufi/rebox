import { useState, type FormEvent } from 'react';
import { ProviderMark } from '../../components/SignIn';
import { plural } from '../../lib/format';
import { useApi } from '../../lib/hooks';
import { useSession } from '../../lib/session';
import { sentence, startSignIn } from '../../lib/signin';
import { Button, Input, Labeled, toast } from '../../ui';
import { useLoad } from '../../lib/load';

export function AccountSettings() {
  const client = useApi();
  const { card, server, signOut, refresh } = useSession();
  const { data: me, error, setData } = useLoad((c, signal) => c.me({ signal }));
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (error) return <p className="settings-error">{error}</p>;
  if (!me) return null;
  const typed = name ?? me.name ?? '';

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      setData(await client.renameMe(typed.trim()));
      setName(null);
      refresh();
      toast('Saved');
    } catch (err) {
      toast(sentence(err), { tone: 'error' });
    }
    setBusy(false);
  };
  const connect = async (provider: string) => {
    setBusy(true);
    try {
      await startSignIn(server, provider, { connect: client });
    } catch (err) {
      toast(sentence(err), { tone: 'error' });
      setBusy(false);
    }
  };
  const everywhere = async () => {
    setBusy(true);
    try {
      await client.signOut(true);
      signOut();
    } catch (err) {
      toast(sentence(err), { tone: 'error' });
      setBusy(false);
    }
  };
  const providers = card?.sign_in ?? [];
  return (
    <div className="settings-body">
      <form className="settings-line" onSubmit={save}>
        <Labeled label="Your name">{(id) => <Input id={id} maxLength={200} autoComplete="name" value={typed} onChange={(e) => setName(e.target.value)} />}</Labeled>
        <Button type="submit" disabled={busy || !typed.trim() || typed.trim() === me.name}>
          Save
        </Button>
      </form>
      {providers.length > 0 && (
        <section>
          <h2>Ways to sign in</h2>
          <ul className="settings-list">
            {providers.map((p) => {
              const used = me.sign_ins.filter((s) => s.provider === p.id);
              return (
                <li key={p.id}>
                  <span className="provider-mark">
                    <ProviderMark id={p.id} />
                  </span>
                  <span className="grow">
                    {p.name}
                    {used.some((s) => s.email) && <span className="muted"> {used.flatMap((s) => s.email ?? []).join(', ')}</span>}
                  </span>
                  {used.length ? (
                    <span className="muted small">Connected</span>
                  ) : (
                    <Button size="sm" disabled={busy} onClick={() => void connect(p.id)}>
                      Connect
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <section>
        <h2>Signed in on {plural(Math.max(1, me.sessions), 'browser')}</h2>
        <Button disabled={busy} onClick={() => void everywhere()}>
          Sign out everywhere
        </Button>
      </section>
    </div>
  );
}
