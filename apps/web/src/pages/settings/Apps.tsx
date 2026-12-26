/** /settings/apps: programs that keep this graph up to date for you, such as an importer on your computer (docs/PROTOCOL.md). */
import { useId, useState, type FormEvent } from 'react';
import type { AppChoice, AppKey } from '../../api';
import { Audience } from '../../components/Audience';
import { relativeTime } from '../../lib/format';
import { useApi } from '../../lib/hooks';
import { useLoad } from '../../lib/load';
import { useSession } from '../../lib/session';
import { sentence } from '../../lib/signin';
import { Button, Dialog, Input, Labeled, Select, toast } from '../../ui';
import { CopyLink } from './CopyLink';

const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-$/, '');

const READS: { value: AppKey['reads']; label: string; team?: true }[] = [
  { value: 'own', label: 'What it wrote, and what everyone sees' },
  { value: 'team', label: 'The Team space too', team: true },
  { value: 'me', label: 'Everything you see' },
];

/** What a client needs to find this graph and get in. */
export const settingsFor = (address: string, key: string) => `REBOX_URL=${address} REBOX_KEY=${key}`;

/** The source rebox-client writes to (docs/CLIENT.md), which every server hands out. */
const SESSIONS = 'sessions';
const clientCommand = (address: string) => `curl -fsSLO ${address}/rebox-client.mjs && node rebox-client.mjs connect ${address} && node rebox-client.mjs start`;

function ConnectDialog({ onClose }: { onClose: (made: boolean) => void }) {
  const client = useApi();
  const { card } = useSession();
  const group = useId();
  const [choice, setChoice] = useState<AppChoice>({ name: 'Agent sessions', source: SESSIONS, team: false, reads: 'own' });
  const [named, setNamed] = useState(false);
  const [key, setKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inTeam = Boolean(card?.you.can?.team);
  const address = client.base || window.location.origin;

  const connect = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setKey((await client.connectApp({ ...choice, name: choice.name.trim() })).key);
    } catch (err) {
      setError(sentence(err));
    }
    setBusy(false);
  };

  if (key)
    return (
      <Dialog open onOpenChange={() => onClose(true)} title={`Connect ${choice.name.trim()}`} description="Give these to the app. The key is shown only now.">
        <div className="invite-form">
          {choice.source === SESSIONS && (
            <Labeled label="For Claude Code and Codex sessions, run this and paste the key">{() => <CopyLink quiet label="Command" link={clientCommand(address)} />}</Labeled>
          )}
          <Labeled label="Address">{() => <CopyLink quiet label="Address" link={address} />}</Labeled>
          <Labeled label="Key">{() => <CopyLink label="Key" link={key} />}</Labeled>
          <Labeled label="Both, for a command line">{() => <CopyLink quiet label="Command line settings" link={settingsFor(address, key)} />}</Labeled>
        </div>
      </Dialog>
    );
  return (
    <Dialog open onOpenChange={() => onClose(false)} title="Connect an app">
      <form className="invite-form" onSubmit={connect}>
        <Labeled label="Name">
          {(id) => (
            <Input
              id={id}
              maxLength={60}
              autoComplete="off"
              value={choice.name}
              onChange={(e) => setChoice({ ...choice, name: e.target.value, source: named ? choice.source : slug(e.target.value) })}
            />
          )}
        </Labeled>
        <Labeled label="Source, the same for this app on each of your computers">
          {(id) => (
            <Input
              id={id}
              maxLength={40}
              autoComplete="off"
              spellCheck={false}
              value={choice.source}
              onChange={(e) => {
                setNamed(true);
                setChoice({ ...choice, source: e.target.value });
              }}
            />
          )}
        </Labeled>
        {inTeam && (
          <div className="labeled" role="radiogroup" aria-labelledby={group}>
            <span className="labeled-name" id={group}>
              Who it may write for
            </span>
            <div className="reaches">
              {[false, true].map((team) => (
                <label key={String(team)} data-space={team ? 'team' : 'me'}>
                  <input type="radio" name={group} checked={choice.team === team} onChange={() => setChoice({ ...choice, team })} />
                  <Audience space={team ? 'team' : 'me'} label={team ? 'Me and my team' : 'Only me'} />
                  <span className="muted small">{team ? 'The app says for each entry whether your team sees it.' : 'Nobody else ever sees what it adds.'}</span>
                </label>
              ))}
            </div>
          </div>
        )}
        <Labeled label="What it can read">
          {(id) => (
            <Select
              id={id}
              label="What it can read"
              value={choice.reads}
              options={READS.filter((r) => inTeam || !r.team)}
              onChange={(reads) => setChoice({ ...choice, reads: reads as AppKey['reads'] })}
            />
          )}
        </Labeled>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <Button type="submit" variant="primary" disabled={busy || !choice.name.trim() || !choice.source}>
            Make a key
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** A key for another graph that follows this one, to send facts here (CONTRACTS §28). It reads and writes nothing else. */
function GraphKeyDialog({ onClose }: { onClose: (made: boolean) => void }) {
  const client = useApi();
  const { card } = useSession();
  const group = useId();
  const [name, setName] = useState('');
  const [edits, setEdits] = useState<'suggest' | 'publish'>('suggest');
  const [key, setKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const make = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setKey((await client.connectApp({ name: name.trim(), edits })).key);
    } catch (err) {
      setError(sentence(err));
    }
    setBusy(false);
  };
  if (key)
    return (
      <Dialog open onOpenChange={() => onClose(true)} title={`Key for ${name.trim()}`} description="An owner of that graph pastes it under Settings, Public graphs. It is shown only now.">
        <div className="invite-form">
          <Labeled label="Key">{() => <CopyLink label="Key" link={key} />}</Labeled>
        </div>
      </Dialog>
    );
  const choices = [
    { value: 'suggest' as const, label: 'Suggest changes', says: 'A steward here reviews each one.' },
    ...(card?.you.can?.publish ? [{ value: 'publish' as const, label: 'Publish changes', says: 'They count at once, under your name.' }] : []),
  ];
  return (
    <Dialog open onOpenChange={() => onClose(false)} title="Key for another graph" description={`A graph that follows ${card?.name} can send facts here with it.`}>
      <form className="invite-form" onSubmit={make}>
        <Labeled label="Name of that graph">{(id) => <Input id={id} maxLength={60} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />}</Labeled>
        <div className="labeled" role="radiogroup" aria-labelledby={group}>
          <span className="labeled-name" id={group}>
            What it may do
          </span>
          <div className="reaches">
            {choices.map((c) => (
              <label key={c.value}>
                <input type="radio" name={group} checked={edits === c.value} onChange={() => setEdits(c.value)} />
                <span>{c.label}</span>
                <span className="muted small">{c.says}</span>
              </label>
            ))}
          </div>
        </div>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <Button type="submit" variant="primary" disabled={busy || !name.trim()}>
            Make a key
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function Row({ app, onEnded }: { app: AppKey; onEnded: () => void }) {
  const client = useApi();
  const [busy, setBusy] = useState(false);
  const end = async () => {
    setBusy(true);
    try {
      await client.endApp(app.id);
      toast(`${app.name} is no longer connected`);
      onEnded();
    } catch (err) {
      toast(sentence(err), { tone: 'error' });
      setBusy(false);
    }
  };
  return (
    <li>
      <span className="grow person-name">
        <span>{app.name}</span>
        <span className="muted small">
          {app.source && `${app.source} · `}
          {app.edits === 'publish' ? 'Publishes changes · ' : app.edits === 'suggest' ? 'Suggests changes · ' : ''}
          {app.last_used_at ? `Used ${relativeTime(app.last_used_at)}` : 'Not used yet'}
        </span>
      </span>
      {app.source && <Audience space={app.team ? 'team' : 'me'} label={app.team ? 'Me and my team' : 'Only me'} />}
      <Button size="sm" disabled={busy} aria-label={`End ${app.name}`} onClick={() => void end()}>
        End
      </Button>
    </li>
  );
}

export function AppSettings() {
  const { data, error, reload } = useLoad((c, signal) => c.apps({ signal }));
  const [connecting, setConnecting] = useState<'app' | 'graph' | null>(null);
  const { card } = useSession();
  if (error) return <p className="settings-error">{error}</p>;
  if (!data) return null;
  const closed = (made: boolean) => {
    setConnecting(null);
    if (made) void reload();
  };
  return (
    <div className="settings-body">
      <section>
        <p className="muted">Apps keep this graph up to date for you, for example with your agent sessions. What they add shows up live, to you alone or to your team too.</p>
        {data.length > 0 && (
          <ul className="settings-list">
            {data.map((a) => (
              <Row key={a.id} app={a} onEnded={() => void reload()} />
            ))}
          </ul>
        )}
        <div className="settings-actions">
          <Button variant={data.length ? 'default' : 'primary'} onClick={() => setConnecting('app')}>
            Connect an app
          </Button>
          {card?.access === 'public' && card.you.can?.suggest && <Button onClick={() => setConnecting('graph')}>Make a key for another graph</Button>}
        </div>
      </section>
      {connecting === 'app' && <ConnectDialog onClose={closed} />}
      {connecting === 'graph' && <GraphKeyDialog onClose={closed} />}
    </div>
  );
}
