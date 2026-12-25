/** What a steward does with bots: add one, pause it, give it a new token, turn it off for good. */
import { MoreHorizontal, Pause, Play } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { WorkerDetail, WorkerSummary } from '../api';
import { clearCache, useApi } from '../lib/hooks';
import { useSession } from '../lib/session';
import { sentence } from '../lib/signin';
import { idFor } from '../lib/vocabulary';
import { CopyLink } from '../pages/settings/CopyLink';
import { Button, ButtonLink, Dialog, IconButton, Input, Labeled, Menu, toast } from '../ui';

/** Names whose facts are kept apart from those of bots. */
const RESERVED = ['people', 'sample'];
const PEOPLE = 'people-external-000000';

function TokenDialog({ token, onClose }: { token: string; onClose: () => void }) {
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title="Give your bot this token"
      description="Copy it now. It is not shown again."
      actions={
        <>
          <ButtonLink to="/api" variant="ghost">
            How a bot writes
          </ButtonLink>
          <Button onClick={onClose}>Done</Button>
        </>
      }
    >
      <CopyLink link={token} label="Token" />
    </Dialog>
  );
}

function NewBot({ bots, onMade, onClose }: { bots: readonly WorkerSummary[]; onMade: (token: string) => void; onClose: () => void }) {
  const client = useApi();
  const { card } = useSession();
  const [name, setName] = useState('');
  const [reads, setReads] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const source = idFor(name, [...RESERVED, ...bots.map((b) => b.source)]);
    try {
      const made = await client.createWorker({
        name: source.replace(/_/g, '-'),
        source,
        layers: [`public/${source}`],
        owner: card?.you.id ?? 'steward',
        ...(reads.trim() ? { description: reads.trim() } : {}),
      });
      clearCache();
      onMade(made.token);
    } catch (err) {
      setError(sentence(err));
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()} title="Add a bot">
      <form className="edit-form" onSubmit={submit}>
        <Labeled label="Name">{(id) => <Input id={id} required autoFocus maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />}</Labeled>
        <Labeled label="What it reads" error={error}>
          {(id) => <Input id={id} maxLength={500} placeholder="A site, a feed, a spreadsheet" value={reads} onChange={(e) => setReads(e.target.value)} />}
        </Labeled>
        <div className="edit-actions">
          <Button type="submit" variant="primary" disabled={busy || !name.trim()}>
            Add
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function useBotSteward() {
  return !!useSession().card?.you.can?.review;
}

export function AddBot({ bots }: { bots: readonly WorkerSummary[] }) {
  const [adding, setAdding] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  return (
    <>
      <Button variant="primary" onClick={() => setAdding(true)}>
        Add a bot
      </Button>
      {adding && (
        <NewBot
          bots={bots}
          onClose={() => setAdding(false)}
          onMade={(made) => {
            setAdding(false);
            setToken(made);
          }}
        />
      )}
      {token && <TokenDialog token={token} onClose={() => setToken(null)} />}
    </>
  );
}

const ASK = {
  token: { title: 'Make a new token?', text: 'The one it has stops working at once.', go: 'Make a new token' },
  off: { title: 'Turn this bot off for good?', text: 'Its token stops working. What it wrote stays in the graph.', go: 'Turn off' },
};

export function BotActions({ bot }: { bot: WorkerDetail }) {
  const client = useApi();
  const steward = useBotSteward();
  const [asking, setAsking] = useState<keyof typeof ASK | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!steward || bot.id === PEOPLE || bot.status === 'revoked') return null;
  const act = async (what: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await what();
      clearCache();
    } catch (err) {
      toast(sentence(err), { tone: 'error' });
    }
    setBusy(false);
    setAsking(null);
  };
  const turn = (status: WorkerDetail['status']) => act(() => client.changeWorker(bot.id, { status }));
  const paused = bot.status === 'paused';
  return (
    <div className="entry-actions">
      <Button variant={paused ? 'primary' : undefined} icon={paused ? <Play size={15} /> : <Pause size={15} />} disabled={busy} onClick={() => void turn(paused ? 'active' : 'paused')}>
        {paused ? 'Turn on' : 'Pause'}
      </Button>
      {bot.owner !== 'rebox' && (
        <Menu
          align="end"
          label="More for this bot"
          trigger={<IconButton label="More for this bot" icon={<MoreHorizontal size={18} />} tooltip={false} />}
          items={[
            { label: 'New token', onSelect: () => setAsking('token') },
            { label: 'Turn off for good', danger: true, onSelect: () => setAsking('off') },
          ]}
        />
      )}
      {asking && (
        <Dialog
          open
          onOpenChange={(open) => !open && setAsking(null)}
          title={ASK[asking].title}
          actions={
            <Button
              variant={asking === 'off' ? 'danger' : 'primary'}
              disabled={busy}
              onClick={() => void (asking === 'off' ? turn('revoked') : act(async () => setToken((await client.newWorkerToken(bot.id)).token)))}
            >
              {ASK[asking].go}
            </Button>
          }
        >
          <p>{ASK[asking].text}</p>
        </Dialog>
      )}
      {token && <TokenDialog token={token} onClose={() => setToken(null)} />}
    </div>
  );
}
