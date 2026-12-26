/** Having the server watch a list (CONTRACTS §29), and what can be done with that once it does. */
import { useState } from 'react';
import type { FollowQuestion, GraphQuestion, Monitor } from '../api';
import { dayText, relativeTime } from '../lib/format';
import { useApi } from '../lib/hooks';
import { followable, followedBy, replaced, useFollowed } from '../lib/monitors';
import { sentence } from '../lib/signin';
import { Button, ButtonLink, Dialog, Input, Labeled, toast } from '../ui';

/** "events since Jan 1, 2024" */
export function windowText({ from, to }: FollowQuestion['during']): string {
  if (from && to) return `events from ${dayText(from)} to ${dayText(to)}`;
  return from ? `events since ${dayText(from)}` : `events up to ${dayText(to!)}`;
}

export function checkedText(m: Monitor): string {
  if (m.state === 'paused') return 'Paused';
  return m.checked_at ? `Checked ${relativeTime(m.checked_at)}` : 'Not checked yet';
}

/** Pause or go on, and stop. Stopping forgets what was found, so it asks first. */
export function MonitorControls({ monitor: m }: { monitor: Monitor }) {
  const client = useApi();
  const { change } = useFollowed();
  const [busy, working] = useState(false);
  const [asking, ask] = useState(false);
  const [error, problem] = useState('');
  const paused = m.state === 'paused';
  const name = m.list?.name ?? 'this list';
  const toggle = async () => {
    working(true);
    try {
      change(replaced(await client.pauseMonitor(m.id, !paused)));
    } catch (e) {
      toast(sentence(e), { tone: 'error' });
    } finally {
      working(false);
    }
  };
  const stop = async () => {
    working(true);
    problem('');
    try {
      await client.stopMonitor(m.id);
      ask(false);
      change((all) => all.filter((x) => x.id !== m.id));
    } catch (e) {
      problem(sentence(e));
    } finally {
      working(false);
    }
  };
  return (
    <div className="follow-controls">
      {m.answer !== 'unavailable' && (
        <Button size="sm" variant="ghost" disabled={busy} onClick={toggle} aria-label={`${paused ? 'Resume' : 'Pause'} ${name}`}>
          {paused ? 'Resume' : 'Pause'}
        </Button>
      )}
      <Dialog
        title={`Stop following ${name}?`}
        open={asking}
        onOpenChange={(open) => {
          problem('');
          ask(open);
        }}
        trigger={
          <Button size="sm" variant="ghost" aria-label={`Stop following ${name}`}>
            Stop
          </Button>
        }
        actions={
          <>
            <Button onClick={() => ask(false)}>Cancel</Button>
            <Button variant="danger" disabled={busy} onClick={stop}>
              Stop following
            </Button>
          </>
        }
      >
        <p>Its changes leave your inbox, read and unread. The list and the graph stay as they are. To take a break and keep them, pause it.</p>
        {error && (
          <p role="alert" className="field-error">
            {error}
          </p>
        )}
      </Dialog>
    </div>
  );
}

function Start({ question, from, to }: { question: Omit<FollowQuestion, 'during'>; from: string; to?: string }) {
  const client = useApi();
  const { change } = useFollowed();
  const [open, toggle] = useState(false);
  const [since, set] = useState(from);
  const [busy, working] = useState(false);
  const [error, problem] = useState('');
  const start = async () => {
    working(true);
    problem('');
    try {
      const made = await client.startMonitor({ ...question, during: { from: since, ...(to ? { to } : {}) } });
      toggle(false);
      change(replaced(made));
    } catch (e) {
      problem(sentence(e));
    } finally {
      working(false);
    }
  };
  return (
    <Dialog
      title="Follow in your inbox"
      open={open}
      onOpenChange={(next) => {
        if (next) {
          set(from);
          problem('');
        }
        toggle(next);
      }}
      trigger={<Button size="sm">Follow in inbox</Button>}
      actions={
        <Button variant="primary" disabled={busy || !since} onClick={start}>
          Follow
        </Button>
      }
    >
      <p>
        Rebox’s server will check everything on this list about once a minute, also while Rebox is closed. Changes recorded from now on wait in your
        inbox. Only you see them, and nothing is emailed.
      </p>
      <Labeled label={question.event === 'ended' ? 'Include anything that ended on or after' : 'Include anything that started on or after'}>
        {(id) => <Input id={id} type="date" value={since} max={to} onChange={(e) => set(e.target.value)} />}
      </Labeled>
      <p className="muted">This date stays fixed{to ? `, and so does the end, ${dayText(to)}` : ''}.</p>
      {error && (
        <p role="alert" className="field-error">
          {error}
        </p>
      )}
    </Dialog>
  );
}

/** Under a monitor in Explore: whether these results are only on this page, or the server follows them too. */
export function FollowMonitor({ question }: { question: GraphQuestion }) {
  const { monitors, off } = useFollowed();
  if (off || !monitors) return null;
  const m = followedBy(question, monitors);
  if (m)
    return (
      <div className="follow-bar" role="group" aria-label="Following">
        <span>
          <b>{m.state === 'paused' ? 'Paused in your inbox' : 'Following in your inbox'}</b> {windowText(m.question.during)}
          {m.state === 'active' && ` · ${checkedText(m)}`}
        </span>
        <ButtonLink size="sm" to="/inbox">
          Open inbox
        </ButtonLink>
        <MonitorControls monitor={m} />
      </div>
    );
  const plan = followable(question);
  return (
    <div className="follow-bar" role="group" aria-label="Following">
      <span>
        <b>On this page only</b> {'why' in plan ? plan.why : 'Rebox can also watch this list while it is closed.'}
      </span>
      {'question' in plan && <Start {...plan} />}
    </div>
  );
}
