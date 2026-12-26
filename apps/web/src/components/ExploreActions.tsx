import { useState } from 'react';
import type { GraphQuestion } from '../api';
import { readQuestion } from '../lib/explore';
import { GRAPH_VIEW, type View, type Views } from '../lib/views';
import { Button, Dialog, Input, TextArea, toast } from '../ui';

export function QueryEditor({ question, raw, apply }: { question?: GraphQuestion; raw?: string; apply: (code: string, op: string) => void }) {
  const [code, set] = useState('');
  const [open, toggle] = useState(false);
  const [error, problem] = useState('');
  const submit = () => {
    try {
      const q = readQuestion(code);
      apply(JSON.stringify(q), q.op);
      toggle(false);
    } catch (e) {
      problem((e as Error).message);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      toast('Query copied');
    } catch {
      problem('Select and copy the query in the editor.');
    }
  };
  return (
    <Dialog
      width={600}
      title="Graph query"
      description="POST /v0/graph"
      open={open}
      onOpenChange={(next) => {
        if (next) {
          set(question ? JSON.stringify(question, null, 2) : (raw ?? JSON.stringify({ op: 'discover', find: 'person', where: [] }, null, 2)));
          problem('');
        }
        toggle(next);
      }}
      trigger={
        <Button
          variant="ghost"
          icon={
            <span className="mono" aria-hidden="true">
              {'{}'}
            </span>
          }
        >
          Query
        </Button>
      }
      actions={
        <>
          <Button onClick={copy}>Copy JSON</Button>
          <Button variant="primary" onClick={submit}>
            Run query
          </Button>
        </>
      }
    >
      <TextArea
        aria-label="Query JSON"
        spellCheck={false}
        className="explore-code mono"
        value={code}
        onChange={(e) => {
          set(e.target.value);
          problem('');
        }}
      />
      {error && (
        <p role="alert" className="field-error">
          {error}
        </p>
      )}
    </Dialog>
  );
}

interface SaveProps {
  saved?: View;
  store: Views;
  params: string;
  initial: string;
  monitor: boolean;
  disabled: boolean;
  show: (v?: View) => void;
}

export function KeepQuestion({ saved, store, params, initial, monitor, disabled, show }: SaveProps) {
  const [name, set] = useState('');
  const [open, toggle] = useState(false);
  const [deleting, ask] = useState(false);
  const [busy, pending] = useState(false);
  const [error, problem] = useState('');
  const commit = async () => {
    pending(true);
    try {
      if (deleting && saved) {
        await store.remove(saved);
        show();
      } else {
        const next = await store.save({ id: saved?.id, name: name.trim(), kind: GRAPH_VIEW, params });
        show(next);
      }
      toggle(false);
    } catch (e) {
      problem((e as Error).message);
    } finally {
      pending(false);
    }
  };
  const label = monitor ? 'monitor' : 'view';
  const action = deleting ? `Delete ${label}` : saved ? 'Save changes' : `Save ${label}`;
  return (
    <Dialog
      title={deleting ? `Delete “${saved?.name}”?` : saved ? `Edit ${label}` : `Save ${label}`}
      open={open}
      onOpenChange={(next) => {
        if (next) {
          set(saved?.name ?? initial);
          ask(false);
          problem('');
        }
        toggle(next);
      }}
      trigger={
        <Button variant={saved ? 'default' : 'primary'} disabled={!saved && disabled}>
          {saved ? `Edit ${label}` : `Save ${label}`}
        </Button>
      }
      actions={
        <>
          {saved && !deleting && (
            <Button variant="ghost" onClick={() => ask(true)}>
              Delete
            </Button>
          )}
          {deleting && <Button onClick={() => ask(false)}>Cancel</Button>}
          <Button variant={deleting ? 'danger' : 'primary'} disabled={busy || (!deleting && (!name.trim() || disabled))} onClick={commit}>
            {action}
          </Button>
        </>
      }
    >
      {deleting ? (
        <p>The entries will stay in the graph.</p>
      ) : (
        <>
          <Input
            value={name}
            maxLength={120}
            aria-label="Name"
            placeholder="Name"
            autoFocus
            onFocus={(e) => e.target.select()}
            onChange={(e) => set(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !busy && !disabled && name.trim()) void commit();
            }}
          />
          <p className="muted">
            {monitor
              ? 'Rebox checks for changes while the app is open. Mark results as read to see only new changes next time.'
              : 'Reopen this search from Views to see current results.'}
          </p>
        </>
      )}
      {error && (
        <p role="alert" className="field-error">
          {error}
        </p>
      )}
    </Dialog>
  );
}
