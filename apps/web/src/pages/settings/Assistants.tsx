/** /settings/assistants: the assistants that read this graph for you over MCP, and how much each one sees. */
import { useId, useState, type FormEvent } from 'react';
import type { Assistant, Reach } from '../../api';
import { Audience } from '../../components/Audience';
import { everyoneOn } from '../../lib/audience';
import { relativeTime } from '../../lib/format';
import { useApi } from '../../lib/hooks';
import { useLoad } from '../../lib/load';
import { useSession } from '../../lib/session';
import { sentence } from '../../lib/signin';
import { Button, Checkbox, Dialog, Input, Labeled, toast } from '../../ui';
import { CopyLink } from './CopyLink';

/** What each reach adds, said so that nobody has to guess what stays out of sight. */
function reachesOf(everyone: string, team: boolean): { sees: Reach; name: string; says: string }[] {
  return [
    { sees: 'everyone', name: everyone, says: 'Only what is already open to them. Nothing private.' },
    ...(team ? [{ sees: 'team' as const, name: 'Team', says: 'Also your team’s facts, notes and pipelines. Not what only you can see.' }] : []),
    { sees: 'me', name: 'Everything you see', says: team ? 'Also what only you can see.' : 'Also the facts and notes only you can see.' },
  ];
}

/** The commands and addresses that connect it, with its key when it needs one. */
function Connection({ name, address, secret }: { name: string; address: string; secret?: string }) {
  const word = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'rebox';
  return (
    <div className="invite-form">
      <Labeled label="Claude Code">{() => <CopyLink label="Command" link={`claude mcp add --transport http ${word} ${address}${secret ? ` --header "Authorization: Bearer ${secret}"` : ''}`} />}</Labeled>
      <Labeled label="Address, for another assistant">{() => <CopyLink quiet label="Address" link={address} />}</Labeled>
      {secret && <Labeled label="Its key, sent as a bearer token">{() => <CopyLink quiet label="Key" link={secret} />}</Labeled>}
    </div>
  );
}

function ConnectDialog({ onClose }: { onClose: (made: boolean) => void }) {
  const client = useApi();
  const { card } = useSession();
  const [name, setName] = useState('Claude');
  const [sees, setSees] = useState<Reach>('everyone');
  const [writes, setWrites] = useState(false);
  const [key, setKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const group = useId();
  const reaches = reachesOf(everyoneOn(card), Boolean(card?.you.can?.team));

  const connect = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setKey((await client.connectAssistant({ name: name.trim(), sees, writes: writes && sees !== 'everyone' })).key);
    } catch (err) {
      setError(sentence(err));
    }
    setBusy(false);
  };

  if (key)
    return (
      <Dialog open onOpenChange={() => onClose(true)} title={`Connect ${name.trim()}`} description="Run this where your assistant is. The key is shown only now.">
        <Connection name={card?.name ?? 'rebox'} address={`${client.base || window.location.origin}/mcp`} secret={key} />
      </Dialog>
    );
  return (
    <Dialog open onOpenChange={() => onClose(false)} title="Connect an assistant">
      <form className="invite-form" onSubmit={connect}>
        <Labeled label="Name">{(id) => <Input id={id} maxLength={60} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />}</Labeled>
        <div className="labeled" role="radiogroup" aria-labelledby={group}>
          <span className="labeled-name" id={group}>
            What it can see
          </span>
          <div className="reaches">
            {reaches.map((r) => (
              <label key={r.sees} data-space={r.sees === 'everyone' ? undefined : r.sees}>
                <input type="radio" name={group} checked={r.sees === sees} onChange={() => setSees(r.sees)} />
                <Audience space={r.sees === 'everyone' ? null : r.sees} label={r.name} />
                <span className="muted small">{r.says}</span>
              </label>
            ))}
          </div>
        </div>
        {sees !== 'everyone' && (
          <label className="check-line">
            <Checkbox label="Let it add notes" checked={writes} onChange={setWrites} />
            <span>
              Let it add notes
              <span className="muted small"> signed with your name and its own</span>
            </span>
          </label>
        )}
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

function Row({ assistant: a, onEnded }: { assistant: Assistant; onEnded: () => void }) {
  const client = useApi();
  const { card } = useSession();
  const [busy, setBusy] = useState(false);
  const end = async () => {
    setBusy(true);
    try {
      await client.endAssistant(a.id);
      toast(`${a.name} can no longer read this graph with its key`);
      onEnded();
    } catch (err) {
      toast(sentence(err), { tone: 'error' });
      setBusy(false);
    }
  };
  const reach = reachesOf(everyoneOn(card), true).find((r) => r.sees === a.sees)!;
  return (
    <li>
      <span className="grow person-name">
        <span>{a.name}</span>
        <span className="muted small">
          {a.last_used_at ? `Used ${relativeTime(a.last_used_at)}` : 'Not used yet'}
          {a.writes && ' · can add notes'}
        </span>
      </span>
      <Audience space={a.sees === 'everyone' ? null : a.sees} label={reach.name} />
      <Button size="sm" disabled={busy} aria-label={`End ${a.name}`} onClick={() => void end()}>
        End
      </Button>
    </li>
  );
}

export function AssistantSettings() {
  const { data, error, reload } = useLoad((c, signal) => c.assistants({ signal }));
  const [connecting, setConnecting] = useState(false);
  if (error) return <p className="settings-error">{error}</p>;
  if (!data) return null;
  return (
    <div className="settings-body">
      <section>
        <p className="muted">Claude and other assistants can answer from this graph. Each has a key of its own, sees only what you choose, and never changes what everyone sees.</p>
        {data.length > 0 && (
          <ul className="settings-list">
            {data.map((a) => (
              <Row key={a.id} assistant={a} onEnded={() => void reload()} />
            ))}
          </ul>
        )}
        <div className="settings-actions">
          <Button variant={data.length ? 'default' : 'primary'} onClick={() => setConnecting(true)}>
            Connect an assistant
          </Button>
        </div>
      </section>
      {connecting && (
        <ConnectDialog
          onClose={(made) => {
            setConnecting(false);
            if (made) void reload();
          }}
        />
      )}
    </div>
  );
}
