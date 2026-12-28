import { useState } from 'react';
import type { Suggestion } from '../../api';
import { Changes, type ChangeLine } from '../../components/Changes';
import { relativeTime } from '../../lib/format';
import { clearCache, useApi } from '../../lib/hooks';
import { sentence } from '../../lib/signin';
import { Button, EmptyState, Input, Popover, toast } from '../../ui';
import { useLoad } from '../../lib/load';

export const linesOf = (s: Pick<Suggestion, 'changes'>): ChangeLine[] =>
  s.changes.map((c) => {
    const said = { value: c.value, valid_from: c.valid_from, valid_to: c.valid_to };
    return { subject: c.subject, predicate: c.predicate, object: c.object, before: c.op === 'remove' ? (c.current ?? said) : c.current, after: c.op === 'remove' ? null : said };
  });

export function Why({ suggestion: s }: { suggestion: Pick<Suggestion, 'note' | 'source'> }) {
  return (
    <>
      {s.note && <p className="note">{s.note}</p>}
      {s.source && (
        <a className="note source" href={s.source} target="_blank" rel="noopener noreferrer nofollow">
          {s.source.replace(/^https?:\/\//, '')}
        </a>
      )}
    </>
  );
}

function Decline({ onDecline, disabled }: { onDecline: (reason: string) => Promise<void>; disabled: boolean }) {
  const [reason, setReason] = useState('');
  return (
    <Popover
      label="Decline"
      align="end"
      trigger={<Button disabled={disabled}>Decline</Button>}
    >
      <form
        className="edit-form"
        onSubmit={(e) => {
          e.preventDefault();
          void onDecline(reason.trim());
        }}
      >
        <Input aria-label="Reason" autoFocus maxLength={1000} placeholder="Reason, for the person (optional)" value={reason} onChange={(e) => setReason(e.target.value)} />
        <div className="edit-actions">
          <Button type="submit" disabled={disabled}>
            Decline
          </Button>
        </div>
      </form>
    </Popover>
  );
}

export interface SuggestionPage {
  suggestions: Suggestion[];
  next: string | null;
}

export function Suggestions({ page, error, onPage, onDecided }: { page?: SuggestionPage; error?: string; onPage: (page: SuggestionPage) => void; onDecided: () => void }) {
  const client = useApi();
  const [busy, setBusy] = useState(false);
  if (!page) return <p className="settings-error">{error}</p>;
  const act = async (s: Suggestion, run: () => Promise<void>) => {
    setBusy(true);
    try {
      await run();
      clearCache();
      onPage({ ...page, suggestions: page.suggestions.filter((x) => x !== s) });
      onDecided();
    } catch (err) {
      toast(sentence(err), { tone: 'error' });
    }
    setBusy(false);
  };
  const accept = (s: Suggestion) =>
    act(s, async () => {
      const { action } = await client.accept(s.id);
      toast(
        'Published',
        action
          ? { action: { label: 'Undo', onClick: () => void client.undo(action).then(() => (clearCache(), toast('Undone')), (err: unknown) => toast(sentence(err), { tone: 'error' })) } }
          : {},
      );
    });
  const older = async () => {
    setBusy(true);
    try {
      const next = await client.suggestions({ before: page.next });
      onPage({ suggestions: [...page.suggestions, ...next.suggestions], next: next.next });
    } catch (err) {
      toast(sentence(err), { tone: 'error' });
    }
    setBusy(false);
  };
  if (!page.suggestions.length && !page.next) return <EmptyState title="No suggestions waiting" />;
  return (
    <>
      <ul className="queue">
        {page.suggestions.map((s) => (
          <li key={s.id} aria-label={`Suggestion ${s.id}`}>
            <div className="queue-main">
              <p className="queue-by">
                <b>{s.author.name ?? s.author.id}</b> {s.via && <span className="muted">with {s.via} </span>}<span className="muted">{relativeTime(s.created_at)}</span>
              </p>
              <Changes lines={linesOf(s)} />
              <Why suggestion={s} />
            </div>
            <div className="queue-actions">
              <Decline
                disabled={busy}
                onDecline={(reason) =>
                  act(s, async () => {
                    await client.decline(s.id, reason);
                    toast('Declined');
                  })
                }
              />
              <Button variant="primary" disabled={busy} onClick={() => void accept(s)}>
                Accept
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {page.next && (
        <Button disabled={busy} onClick={() => void older()}>
          Older
        </Button>
      )}
    </>
  );
}

const STATUS = { open: 'Waiting for a steward', accepted: 'Published', declined: 'Declined', withdrawn: 'Withdrawn' };

export function MySuggestions() {
  const client = useApi();
  const { data, error, setData } = useLoad(async (c, signal) => {
    const lists = await Promise.all((['open', 'declined', 'accepted'] as const).map((status) => c.suggestions({ status, signal })));
    return lists.flatMap((l) => l.suggestions);
  });
  if (error) return <p className="settings-error">{error}</p>;
  if (!data) return null;
  if (!data.length) return <EmptyState title="You have not suggested anything yet" />;
  const withdraw = async (s: Suggestion) => {
    try {
      await client.withdraw(s.id);
      setData(data.filter((x) => x !== s));
    } catch (err) {
      toast(sentence(err), { tone: 'error' });
    }
  };
  return (
    <ul className="queue">
      {data.map((s) => (
        <li key={s.id}>
          <div className="queue-main">
            <p className="queue-by">
              <b>{STATUS[s.status]}</b> <span className="muted">{relativeTime(s.decided_at ?? s.created_at)}</span>
            </p>
            {s.reason && <p>{s.reason}</p>}
            <Changes lines={linesOf(s)} />
            <Why suggestion={s} />
          </div>
          {s.status === 'open' && (
            <div className="queue-actions">
              <Button onClick={() => void withdraw(s)}>Withdraw</Button>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
