/** /settings/assistants: the assistants that read this graph for you over MCP, and how much each one sees. */
import { useId, useState, type FormEvent } from 'react';
import type { Assistant, AssistantChoice, Reach } from '../../api';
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

/** What to call an assistant, how much it sees, and whether it may add notes, make views and suggest changes. */
export function AssistantFields({ value, onChange }: { value: AssistantChoice; onChange: (value: AssistantChoice) => void }) {
  const { card } = useSession();
  const group = useId();
  return (
    <>
      <Labeled label="Name">{(id) => <Input id={id} maxLength={60} autoComplete="off" value={value.name} onChange={(e) => onChange({ ...value, name: e.target.value })} />}</Labeled>
      <div className="labeled" role="radiogroup" aria-labelledby={group}>
        <span className="labeled-name" id={group}>
          What it can see
        </span>
        <div className="reaches">
          {reachesOf(everyoneOn(card), Boolean(card?.you.can?.team)).map((r) => (
            <label key={r.sees} data-space={r.sees === 'everyone' ? undefined : r.sees}>
              <input type="radio" name={group} checked={r.sees === value.sees} onChange={() => onChange({ ...value, sees: r.sees, writes: value.writes && r.sees !== 'everyone' })} />
              <Audience space={r.sees === 'everyone' ? null : r.sees} label={r.name} />
              <span className="muted small">{r.says}</span>
            </label>
          ))}
        </div>
      </div>
      {value.sees !== 'everyone' && (
        <label className="check-line">
          <Checkbox label="Let it add notes, make views and suggest changes" checked={value.writes} onChange={(writes) => onChange({ ...value, writes })} />
          <span>
            Let it add notes, make views and suggest changes
            <span className="muted small"> Notes and views are signed with your name and its own. No fact changes until you approve it.</span>
          </span>
        </label>
      )}
    </>
  );
}

export const FIRST_CHOICE: AssistantChoice = { name: 'Claude', sees: 'everyone', writes: false };
export const tidy = (c: AssistantChoice): AssistantChoice => ({ ...c, name: c.name.trim() });

/** The command that adds this graph to Claude Code, with a key when it has one. */
function command(graph: string, address: string, secret?: string): string {
  const word = graph.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'rebox';
  return `claude mcp add --transport http ${word} ${address}${secret ? ` --header "Authorization: Bearer ${secret}"` : ''}`;
}

/** Most assistants sign in: they are given the address, and send the person to /connect. A key is for the rest. */
function ConnectDialog({ onClose }: { onClose: (made: boolean) => void }) {
  const client = useApi();
  const { card } = useSession();
  const [byKey, setByKey] = useState(false);
  const [choice, setChoice] = useState(FIRST_CHOICE);
  const [key, setKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const graph = card?.name ?? 'rebox';
  const address = `${client.base || window.location.origin}/mcp`;
  // A public graph answers at /mcp without asking who it is.
  const signIn = card?.access === 'private' ? address : `${address}/me`;

  const connect = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setKey((await client.connectAssistant(tidy(choice))).key);
    } catch (err) {
      setError(sentence(err));
    }
    setBusy(false);
  };

  if (key)
    return (
      <Dialog open onOpenChange={() => onClose(true)} title={`Connect ${choice.name.trim()}`} description="Run this where your assistant is. The key is shown only now.">
        <div className="invite-form">
          <Labeled label="Claude Code">{() => <CopyLink label="Command" link={command(graph, address, key)} />}</Labeled>
          <Labeled label="Address, for another assistant">{() => <CopyLink quiet label="Address" link={address} />}</Labeled>
          <Labeled label="Its key, sent as a bearer token">{() => <CopyLink quiet label="Key" link={key} />}</Labeled>
        </div>
      </Dialog>
    );
  if (!byKey)
    return (
      <Dialog open onOpenChange={() => onClose(true)} title="Connect an assistant" description="It sends you back here, where you choose what it can see.">
        <div className="invite-form">
          <Labeled label="Claude: add a custom connector with this address">{() => <CopyLink label="Address" link={signIn} />}</Labeled>
          <Labeled label="Claude Code: run this, then /mcp to sign in">{() => <CopyLink quiet label="Command" link={command(graph, signIn)} />}</Labeled>
          <button type="button" className="link-btn" onClick={() => setByKey(true)}>
            Make a key for one that cannot sign in
          </button>
        </div>
      </Dialog>
    );
  return (
    <Dialog open onOpenChange={() => onClose(false)} title="Make a key">
      <form className="invite-form" onSubmit={connect}>
        <AssistantFields value={choice} onChange={setChoice} />
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <Button type="submit" variant="primary" disabled={busy || !choice.name.trim()}>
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
      toast(`${a.name} is no longer connected`);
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
          {a.from && `${a.from === 'localhost' ? 'On a computer' : a.from} · `}
          {a.last_used_at ? `Used ${relativeTime(a.last_used_at)}` : 'Not used yet'}
          {a.writes && ' · can add notes, make views and suggest changes'}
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
        <p className="muted">Claude and other assistants can answer from this graph. Each sees only what you choose, and changes no fact unless you approve it.</p>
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
