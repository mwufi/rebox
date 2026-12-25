/** Find something in the graph by name, or name something new. */
import { Plus, Search } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { EntityRef } from '../api';
import { displayName } from '../lib/format';
import { useApi, useDebounced } from '../lib/hooks';
import { Avatar, Input, PrivateMark } from '../ui';

const DOMAIN = /^(?:https?:\/\/)?(?:www\.)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?:[/?#].*)?$/i;
const LINKEDIN = /linkedin\.com\/(?:in|company|school|pub)\//i;

/** What typed text says about something not in the graph yet: a web address identifies it, anything else names it. */
export function readNew(text: string, kind: string): { name?: string; keys?: Record<string, string> } {
  const t = text.trim();
  if (LINKEDIN.test(t)) return { keys: { linkedin: t } };
  if (kind === 'person' && /^\S+@\S+\.\S+$/.test(t)) return { name: t.split('@')[0], keys: { email: t } };
  const domain = kind === 'company' && !/\s/.test(t) ? DOMAIN.exec(t)?.[1] : undefined;
  return domain ? { keys: { domain: domain.toLowerCase() } } : { name: t };
}

export function FindEntry({ label, kind, placeholder = 'Search', onPick, onNew, autoFocus = true }: {
  label: string;
  kind?: string;
  placeholder?: string;
  onPick: (entry: EntityRef) => void;
  /** Offers to add the typed text when given. */
  onNew?: (text: string) => void;
  autoFocus?: boolean;
}) {
  const client = useApi();
  const listId = useId();
  const [text, setText] = useState('');
  const q = useDebounced(text.trim(), 140);
  const [found, setFound] = useState<{ q: string; hits: EntityRef[] }>({ q: '', hits: [] });
  const [active, setActive] = useState(0);

  useEffect(() => {
    if (!q) return setFound({ q: '', hits: [] });
    const ctl = new AbortController();
    client
      .search(q, { kind, limit: 6, signal: ctl.signal })
      .then((hits) => {
        setFound({ q, hits });
        setActive(0);
      })
      .catch(() => !ctl.signal.aborted && setFound({ q, hits: [] }));
    return () => ctl.abort();
  }, [client, q, kind]);

  const hits = text.trim() ? found.hits : [];
  const rows = [
    ...hits.map((h) => ({ key: h.id, body: <><Avatar entity={h} size={20} /><span className="menu-label">{displayName(h)}</span><PrivateMark id={h.id} /></>, pick: () => onPick(h) })),
    ...(onNew && text.trim() ? [{ key: 'new', body: <><Plus size={16} aria-hidden /><span className="menu-label">Add “{text.trim()}”</span></>, pick: () => onNew(text.trim()) }] : []),
  ];
  // Enter before the search is back waits for it: picking "Add" too early would make a second Acme.
  const waiting = useRef(false);
  useEffect(() => {
    if (!waiting.current || found.q !== text.trim()) return;
    waiting.current = false;
    rows[active]?.pick();
  }, [found]);
  const onKeyDown = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (step) {
      e.preventDefault();
      setActive((a) => Math.min(rows.length - 1, Math.max(0, a + step)));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (found.q === text.trim()) rows[active]?.pick();
      else waiting.current = true;
    }
  };

  return (
    <div className="crm-find">
      <Input
        icon={<Search size={16} />}
        autoFocus={autoFocus}
        role="combobox"
        aria-label={label}
        aria-expanded={rows.length > 0}
        aria-controls={listId}
        aria-activedescendant={rows[active] && `${listId}-${active}`}
        autoComplete="off"
        placeholder={placeholder}
        value={text}
        onChange={(e) => {
          waiting.current = false;
          setText(e.target.value);
        }}
        onKeyDown={onKeyDown}
      />
      <ul id={listId} role="listbox" aria-label={label}>
        {rows.map((r, i) => (
          <li key={r.key} id={`${listId}-${i}`} role="option" aria-selected={i === active} className="menu-item" data-highlighted={i === active || undefined} onMouseEnter={() => setActive(i)} onClick={r.pick}>
            {r.body}
          </li>
        ))}
      </ul>
    </div>
  );
}
