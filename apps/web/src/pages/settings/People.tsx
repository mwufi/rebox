import { MoreHorizontal, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { Account, GraphRole, GraphSettings, Invite } from '../../api';
import { ROLE_NAMES } from '../../components/AccountMenu';
import { saveFile } from '../../lib/csv';
import { hostOf, plural, relativeTime } from '../../lib/format';
import { useApi } from '../../lib/hooks';
import { useSession } from '../../lib/session';
import { sentence } from '../../lib/signin';
import { Avatar, Button, Dialog, IconButton, Input, Labeled, Menu, Select, toast, type MenuItem } from '../../ui';
import { useLoad } from '../../lib/load';
import { CopyLink } from './CopyLink';

const ROLES = (Object.keys(ROLE_NAMES) as GraphRole[]).map((value) => ({ value, label: ROLE_NAMES[value] }));
const dayOf = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
const failed = (err: unknown) => toast(sentence(err), { tone: 'error' });

const USES = [
  { value: '1', label: 'One person' },
  { value: '10', label: 'Up to 10 people' },
  { value: '100', label: 'Up to 100 people' },
];

function InviteDialog({ onClose }: { onClose: (made: boolean) => void }) {
  const client = useApi();
  const { card } = useSession();
  const checksMail = card?.sign_in?.some((p) => p.id === 'google' || p.id === 'sso');
  const [role, setRole] = useState<GraphRole>('member');
  const [uses, setUses] = useState('1');
  const [email, setEmail] = useState('');
  const [made, setMade] = useState<{ link: string; expires_at: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const many = role === 'member' || role === 'editor';

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const to = email.trim();
    try {
      setMade(await client.createInvite({ role, ...(to ? { email: to } : { uses: many ? Number(uses) : 1 }) }));
    } catch (err) {
      setError(sentence(err));
    }
    setBusy(false);
  };

  if (made)
    return (
      <Dialog open onOpenChange={() => onClose(true)} title="Send them this link" description={`It works until ${dayOf(made.expires_at)} and is shown only now.`}>
        <CopyLink link={made.link} />
      </Dialog>
    );
  return (
    <Dialog open onOpenChange={() => onClose(false)} title="Invite people">
      <form className="invite-form" onSubmit={create}>
        <Labeled label="Role">{(id) => <Select id={id} label="Role" value={role} onChange={(v) => setRole(v as GraphRole)} options={ROLES} />}</Labeled>
        {many && !email.trim() && <Labeled label="The link lets in">{(id) => <Select id={id} label="The link lets in" value={uses} onChange={setUses} options={USES} />}</Labeled>}
        {checksMail && (
          <Labeled label="Only this email address (optional)">{(id) => <Input id={id} type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />}</Labeled>
        )}
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <Button type="submit" variant="primary" disabled={busy}>
            Make a link
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function Joining() {
  const client = useApi();
  const { data: rules, error, setData } = useLoad((c, signal) => c.settings({ signal }));
  const [domain, setDomain] = useState('');
  const [role, setRole] = useState<'member' | 'editor'>('member');
  const { card } = useSession();
  if (error) return <p className="settings-error">{error}</p>;
  if (!rules) return null;
  const checksMail = card?.sign_in?.some((p) => p.id === 'google' || p.id === 'sso');
  const save = async (change: Partial<GraphSettings>) => {
    try {
      setData(await client.saveSettings(change));
      return true;
    } catch (err) {
      failed(err);
      return false;
    }
  };
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (await save({ join_domains: [...rules.join_domains, { domain: domain.trim(), role }] })) setDomain('');
  };
  return (
    <section>
      <h2>Who can join</h2>
      <Select
        label="Who can join"
        value={rules.joining}
        onChange={(v) => void save({ joining: v as GraphSettings['joining'] })}
        options={[{ value: 'invited', label: 'People you invite' }, ...(rules.access === 'public' ? [{ value: 'anyone', label: 'Anyone who signs in' }] : [])]}
      />
      {checksMail && (
        <>
          {rules.join_domains.length > 0 && (
            <ul className="settings-list">
              {rules.join_domains.map((d) => (
                <li key={d.domain}>
                  <span className="grow">Anyone at {d.domain}</span>
                  <span className="muted">{ROLE_NAMES[d.role]}</span>
                  <IconButton size="sm" label={`Remove ${d.domain}`} icon={<X size={14} />} onClick={() => void save({ join_domains: rules.join_domains.filter((x) => x !== d) })} />
                </li>
              ))}
            </ul>
          )}
          <form className="domain-form" onSubmit={add}>
            <Input aria-label="Email domain" placeholder="Let in a whole domain: example.com" value={domain} onChange={(e) => setDomain(e.target.value)} />
            <Select label="Role for the domain" value={role} onChange={(v) => setRole(v as 'member' | 'editor')} options={ROLES.slice(0, 2)} />
            <Button type="submit" disabled={!domain.trim()}>
              Add
            </Button>
          </form>
        </>
      )}
    </section>
  );
}

function Person({ account, onChange, onLink }: { account: Account; onChange: (next: Partial<Account>) => void; onLink: (link: string) => void }) {
  const client = useApi();
  const { card } = useSession();
  const [confirming, setConfirming] = useState(false);
  const name = account.name ?? account.id;
  const you = card?.you.id === account.id;
  const active = account.status === 'active';
  const change = async (body: { role?: GraphRole; status?: Account['status'] }) => {
    try {
      onChange(await client.changeAccount(account.id, body));
    } catch (err) {
      failed(err);
    }
    setConfirming(false);
  };
  const items: MenuItem[] = [
    ...(active && account.sign_ins.length === 0
      ? [{ label: 'Make a sign-in link', onSelect: () => void client.signInLink(account.id).then((r) => onLink(r.link), failed) }]
      : []),
    ...(account.has_token ? [{ label: 'End the API token', onSelect: () => void client.endToken(account.id).then(() => onChange({ has_token: false }), failed) }] : []),
    active ? { label: 'Remove access', danger: true, onSelect: () => setConfirming(true) } : { label: 'Give access back', onSelect: () => void change({ status: 'active' }) },
  ];
  const email = account.sign_ins.find((s) => s.email)?.email;
  return (
    <li className={active ? undefined : 'off'}>
      <Avatar className="person-pic" size={32} entity={{ id: account.id, kind: 'person', name }} />
      <span className="grow person-name">
        <span>
          {name}
          {you && <span className="muted"> (you)</span>}
        </span>
        <span className="muted small">
          {email ?? account.id}
          {account.has_token && <span> · API token{account.token_used_at ? `, used ${relativeTime(account.token_used_at)}` : ', never used'}</span>}
          {!!account.assistants?.length && <span> · {plural(account.assistants.length, 'assistant')}</span>}
          <span className="person-seen"> · {account.last_seen_at ? `seen ${relativeTime(account.last_seen_at)}` : 'not signed in yet'}</span>
        </span>
      </span>
      {active ? (
        <Select size="sm" label={`Role of ${name}`} value={account.role} onChange={(v) => void change({ role: v as GraphRole })} options={ROLES} />
      ) : (
        <span className="muted small">No access</span>
      )}
      <Menu align="end" label={name} trigger={<IconButton label={`More for ${name}`} icon={<MoreHorizontal size={16} />} tooltip={false} />} items={items} />
      <Dialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Remove access for ${name}?`}
        actions={
          <Button variant="danger" onClick={() => void change({ status: 'revoked' })}>
            Remove access
          </Button>
        }
      >
        <p>They are signed out at once. What they added to the graph stays, and you can give access back.</p>
      </Dialog>
    </li>
  );
}

export function PeopleSettings() {
  const client = useApi();
  const { card } = useSession();
  const people = useLoad((c, signal) => c.accounts({ signal }));
  const invites = useLoad((c, signal) => c.invites({ signal }));
  const [inviting, setInviting] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const error = people.error ?? invites.error;
  if (error) return <p className="settings-error">{error}</p>;
  if (!people.data || !invites.data) return null;

  const download = async () => {
    try {
      saveFile(await client.download('/v0/admin/users.csv'), `people-${hostOf(client.base || window.location.href)}-${new Date().toISOString().slice(0, 10)}.csv`);
    } catch (err) {
      failed(err);
    }
  };
  const cancel = async (i: Invite) => {
    try {
      await client.cancelInvite(i.id);
      invites.setData(invites.data!.filter((x) => x !== i));
    } catch (err) {
      failed(err);
    }
  };
  const order = [...people.data].sort((a, b) => Number(a.status === 'revoked') - Number(b.status === 'revoked') || (a.name ?? a.id).localeCompare(b.name ?? b.id));
  return (
    <div className="settings-body wide">
      <section>
        <header className="settings-head">
          <h2>
            People <span className="muted">{order.filter((a) => a.status === 'active').length}</span>
          </h2>
          <span className="settings-actions">
            <Button onClick={() => void download()}>Download CSV</Button>
            <Button variant="primary" onClick={() => setInviting(true)}>
              Invite
            </Button>
          </span>
        </header>
        <ul className="settings-list people">
          {order.map((a) => (
            <Person
              key={a.id}
              account={a}
              onLink={setLink}
              onChange={(next) => people.setData(people.data!.map((x) => (x.id === a.id ? { ...x, ...next } : x)))}
            />
          ))}
        </ul>
      </section>
      {invites.data.length > 0 && (
        <section>
          <h2>Open invites</h2>
          <ul className="settings-list">
            {invites.data.map((i) => (
              <li key={i.id}>
                <span className="grow">
                  {ROLE_NAMES[i.role]}
                  <span className="muted">
                    {i.email ? ` for ${i.email}` : i.uses_left + i.used > 1 ? `, ${i.used} of ${i.uses_left + i.used} used` : ''} · until {dayOf(i.expires_at)}
                  </span>
                </span>
                <Button size="sm" variant="ghost" onClick={() => void cancel(i)}>
                  Cancel
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {(card?.sign_in?.length ?? 0) > 0 && <Joining />}
      {inviting && (
        <InviteDialog
          onClose={(made) => {
            setInviting(false);
            if (made) void invites.reload();
          }}
        />
      )}
      {link && (
        <Dialog open onOpenChange={() => setLink(null)} title="Send them this link" description="It works once, for a day. Using it signs them out everywhere else, and they see that you made it.">
          <CopyLink link={link} />
        </Dialog>
      )}
    </div>
  );
}
