import { useState, type FormEvent } from 'react';
import { ProviderMark } from '../../components/SignIn';
import { plural, relativeTime } from '../../lib/format';
import { useApi } from '../../lib/hooks';
import { useSession } from '../../lib/session';
import { sentence, startSignIn } from '../../lib/signin';
import { Button, Dialog, Input, Labeled, toast } from '../../ui';
import { useLoad } from '../../lib/load';
import { CopyLink } from './CopyLink';

export function AccountSettings() {
  const client = useApi();
  const { card, server, signIn, refresh } = useSession();
  const { data: me, error, setData, reload } = useLoad((c, signal) => c.me({ signal }));
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<string | null>(null);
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
  const attempt = async (what: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await what();
    } catch (err) {
      toast(sentence(err), { tone: 'error' });
    }
    setBusy(false);
  };
  const others = () =>
    attempt(async () => {
      const { token } = await client.signOutOthers();
      if (token) return signIn(token);
      await reload();
      toast('Signed out everywhere else');
    });
  const makeLink = () => attempt(async () => setLink((await client.ownSignInLink()).link));
  const providers = card?.sign_in ?? [];
  const canLink = me.sign_ins.length === 0;
  const canSignOut = me.sessions > 1 || me.entries.length > 0;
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
      {(canLink || canSignOut) && (
        <section>
          <h2>Signed in on {plural(Math.max(1, me.sessions), 'device')}</h2>
          <div className="settings-actions">
            {canLink && (
              <Button disabled={busy} onClick={() => void makeLink()}>
                Sign in on another device
              </Button>
            )}
            {canSignOut && (
              <Button disabled={busy} onClick={() => void others()}>
                Sign out other devices
              </Button>
            )}
          </div>
          {canSignOut && <p className="muted small">That also ends your access token and your assistants.</p>}
        </section>
      )}
      {me.entries.length > 0 && (
        <section>
          <h2>Access made by someone else</h2>
          <ul className="settings-list">
            {me.entries.map((e) => (
              <li key={e.at}>
                <span className="grow">
                  {e.by.id === 'admin' ? 'The server’s operator' : (e.by.name ?? e.by.id)} {e.how === 'link' ? 'made a sign-in link that was used' : 'made an access token'}
                </span>
                <span className="muted small">{relativeTime(e.at)}</span>
              </li>
            ))}
          </ul>
          <p className="muted small">If you did not ask for it, sign out other devices.</p>
        </section>
      )}
      {link && (
        <Dialog open onOpenChange={() => setLink(null)} title="Open this link on the other device" description="It signs you in once and works for a day.">
          <CopyLink link={link} />
        </Dialog>
      )}
    </div>
  );
}
