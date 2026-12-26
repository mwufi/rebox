/** What can be asked about a whole entry: that it is a duplicate, or that it should come down (CONTRACTS §19, §20). */
import { Copy, EyeOff, Send, Trash2 } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import type { EntityRef, Upstream } from '../api';
import { displayName, kindLabel } from '../lib/format';
import { clearCache, useApi, useAsync } from '../lib/hooks';
import { useSession } from '../lib/session';
import { sentence } from '../lib/signin';
import { Button, Dialog, Input, Labeled, Select, toast, type MenuItem } from '../ui';
import { EntityPicker } from './EntityPicker';
import { mergedToast } from './merged';
import { SendTo } from './SendTo';

type Entry = Pick<EntityRef, 'id' | 'kind' | 'name'>;

/** One dialog with a form: a title, its fields, and a button that sends it. */
function Ask({ title, action, danger, ready, onSend, onClose, children }: { title: string; action: string; danger?: boolean; ready: boolean; onSend: () => Promise<void>; onClose: () => void; children: ReactNode }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSend();
    } catch (err) {
      setError(sentence(err));
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={onClose} title={title}>
      <form className="edit-form" onSubmit={submit}>
        {children}
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <div className="edit-actions">
          <Button type="submit" variant={danger ? 'danger' : 'primary'} disabled={busy || !ready}>
            {action}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function ReportDuplicate({ entity, onClose }: { entity: Entry; onClose: () => void }) {
  const client = useApi();
  const { refresh } = useSession();
  const [of, setOf] = useState('');
  const [keep, setKeep] = useState<'this' | 'other'>('this');
  const steward = useSession().card?.you.can?.review;
  const merge = async () => {
    const [from, into] = keep === 'this' ? [of, entity.id] : [entity.id, of];
    await client.merge({ from, into });
    clearCache();
    mergedToast(client, [from]);
  };
  const report = async () => {
    await client.reportDuplicate(entity.id, of);
    toast('Sent to the stewards');
  };
  return (
    <Ask
      title={`Is ${displayName(entity)} here twice?`}
      action={steward ? 'Merge' : 'Send to the stewards'}
      ready={!!of && of !== entity.id}
      onClose={onClose}
      onSend={async () => {
        await (steward ? merge() : report());
        refresh();
        onClose();
      }}
    >
      <div className="labeled">
        <span className="labeled-name">The same as</span>
        <EntityPicker label="The same as" kind={entity.kind} value={of} onChange={setOf} placeholder={`Find the other ${kindLabel(entity.kind, 1)}`} />
      </div>
      {steward && (
        <Labeled label="Keep">
          {(id) => (
            <Select
              id={id}
              label="Keep"
              value={keep}
              onChange={(v) => setKeep(v as 'this' | 'other')}
              options={[
                { value: 'this', label: 'This entry' },
                { value: 'other', label: 'The other entry' },
              ]}
            />
          )}
        </Labeled>
      )}
    </Ask>
  );
}

export function AskRemoval({ entity, onClose }: { entity: Entry; onClose: () => void }) {
  const client = useApi();
  const { refresh } = useSession();
  const [reason, setReason] = useState('');
  return (
    <Ask
      title={`Ask to remove ${displayName(entity)}`}
      action="Send to the owners"
      ready={!!reason.trim()}
      onClose={onClose}
      onSend={async () => {
        await client.askRemoval(entity.id, reason.trim());
        refresh();
        toast('Sent to the owners');
        onClose();
      }}
    >
      <Labeled label="Why">{(id) => <Input id={id} maxLength={1000} placeholder="This is me and I want to be taken off" value={reason} onChange={(e) => setReason(e.target.value)} />}</Labeled>
    </Ask>
  );
}

/** For a visitor, who has no account to ask with: whom to write to. */
export function WhoToAsk({ entity, contact, onClose }: { entity: Entry; contact: string; onClose: () => void }) {
  const name = displayName(entity);
  const page = `${window.location.origin}${window.location.pathname}`;
  const href = /^https?:\/\/\S+$/.test(contact)
    ? contact
    : /^[^\s@]+@[^\s@]+$/.test(contact)
      ? `mailto:${contact}?subject=${encodeURIComponent(`Remove ${name}`)}&body=${encodeURIComponent(`Please remove this page:\n${page}\n`)}`
      : null;
  return (
    <Dialog open onOpenChange={onClose} title={`Ask to remove ${name}`}>
      <p>
        Write to {href ? <a className="text-link" href={href}>{contact}</a> : <b>{contact}</b>} and say which page it is. You do not need an account.
      </p>
    </Dialog>
  );
}

export function TakeDown({ entity, onClose, onDone }: { entity: Entry; onClose: () => void; onDone: () => void }) {
  const client = useApi();
  const { refresh } = useSession();
  const [reason, setReason] = useState('');
  return (
    <Ask
      title={`Take down ${displayName(entity)}?`}
      action="Take down for good"
      danger
      ready={!!reason.trim()}
      onClose={onClose}
      onSend={async () => {
        await client.takeDown(entity.id, reason.trim());
        clearCache();
        refresh();
        toast('Taken down');
        onDone();
      }}
    >
      <p>This deletes the entry and everything anyone has said about it, private notes included. It cannot be undone. Bots cannot add it back, and a new entry with the same name waits for you in Review.</p>
      <Labeled label="Reason, kept on record without the name">{(id) => <Input id={id} maxLength={1000} placeholder="Asked to be removed" value={reason} onChange={(e) => setReason(e.target.value)} />}</Labeled>
    </Ask>
  );
}

/** Menu items for an entry's own menu, and the dialogs they open. Put `dialogs` anywhere on the page. */
export function useEntryActions(entity: Entry | undefined): { items: MenuItem[]; dialogs: ReactNode } {
  const { card } = useSession();
  const you = card?.you;
  const contact = card?.contact?.trim();
  const navigate = useNavigate();
  const [open, setOpen] = useState<'duplicate' | 'ask' | 'write' | 'down' | null>(null);
  const [sending, setSending] = useState<Upstream | null>(null);
  const client = useApi();
  // Who may send is a steward; an older server follows nothing.
  const { data: followed } = useAsync(you?.role === 'user' && you.can?.review ? 'upstreams' : null, (signal) => client.upstreams({ signal }));
  const close = () => setOpen(null);
  if (!entity) return { items: [], dialogs: null };
  const send: MenuItem[] = (followed?.upstreams ?? []).flatMap((u) => (u.sends && u.state !== 'ending' ? [{ label: `Send to ${u.name}`, icon: <Send size={15} />, onSelect: () => setSending(u) }] : []));
  const sendDialog = sending && <SendTo entity={entity} to={sending} onClose={() => setSending(null)} />;
  if (!entity.id.startsWith('rbx:')) return { items: send, dialogs: sendDialog };
  const items: MenuItem[] = [
    ...send,
    ...(you?.role === 'user' && you.can?.suggest ? [{ label: 'Report a duplicate', icon: <Copy size={15} />, onSelect: () => setOpen('duplicate') }] : []),
    ...(you?.can?.remove
      ? [{ label: 'Take down', icon: <Trash2 size={15} />, danger: true, onSelect: () => setOpen('down') }]
      : you?.role === 'user' && you.can
        ? [{ label: 'Ask to remove', icon: <EyeOff size={15} />, onSelect: () => setOpen('ask') }]
        : you?.role === 'anonymous' && contact
          ? [{ label: 'Ask to remove', icon: <EyeOff size={15} />, onSelect: () => setOpen('write') }]
          : []),
  ];
  return {
    items,
    dialogs: (
      <>
        {sendDialog}
        {open === 'duplicate' && <ReportDuplicate entity={entity} onClose={close} />}
        {open === 'ask' && <AskRemoval entity={entity} onClose={close} />}
        {open === 'write' && contact && <WhoToAsk entity={entity} contact={contact} onClose={close} />}
        {open === 'down' && <TakeDown entity={entity} onClose={close} onDone={() => navigate('/', { replace: true })} />}
      </>
    ),
  };
}
