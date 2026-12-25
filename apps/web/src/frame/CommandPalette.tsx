import { Dialog as Base } from '@base-ui/react/dialog';
import { ArrowRight, Globe, List, Plus, Search } from 'lucide-react';
import { useId, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAddEntry } from '../components/AddEntry';
import { KindGlyph } from '../components/bits';
import { displayName, kindLabel, plural, titled } from '../lib/format';
import { useGraphSearch } from '../lib/graphSearch';
import { serverHref } from '../lib/servers';
import { useSession } from '../lib/session';
import { useKindCounts } from '../lib/stats';
import { Avatar, PrivateMark } from '../ui';

interface Entry {
  key: string;
  icon: ReactNode;
  label: string;
  /** The entry it opens, to mark one that not everyone can see. */
  id?: string;
  hint?: string;
  go: () => void;
}
interface Section {
  heading?: string;
  entries: Entry[];
}


export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Base.Root open={open} onOpenChange={onOpenChange}>
      <Base.Portal>
        <Base.Backdrop className="backdrop" />
        <Base.Popup className="dialog palette">
          <Base.Title className="sr-only">Search</Base.Title>
          <Results close={() => onOpenChange(false)} />
        </Base.Popup>
      </Base.Portal>
    </Base.Root>
  );
}

function Results({ close }: { close: () => void }) {
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const navigate = useNavigate();
  const { server, servers } = useSession();
  const kinds = useKindCounts();
  const adding = useAddEntry();
  const { groups, loading, others, askOthers } = useGraphSearch(q);
  const listId = useId();
  const text = q.trim().toLowerCase();

  const sections = useMemo<Section[]>(() => {
    const go = (to: string) => () => {
      close();
      navigate(to);
    };
    const pages: Entry[] = [
      ...kinds.map(({ kind, count }) => ({ key: `kind:${kind}`, icon: <KindGlyph kind={kind} />, label: titled(kindLabel(kind)), hint: count?.toLocaleString('en-US'), go: go(`/t/${kind}`) })),
      { key: 'lists', icon: <List size={16} />, label: 'Lists', go: go('/lists') },
    ].filter((p) => !text || p.label.toLowerCase().startsWith(text));
    const found = groups.map((g) => ({
      heading: servers.length > 1 ? g.name : undefined,
      entries: g.hits.map((h) => ({
        key: `${g.server.key}|${h.id}`,
        icon: <Avatar entity={h} size={24} />,
        label: displayName(h),
        id: h.id,
        hint: kindLabel(h.kind, 1),
        go: () => {
          const path = `/e/${encodeURIComponent(h.id)}`;
          if (g.server.key === server.key) return go(path)();
          window.location.assign(serverHref(g.server.key, path));
        },
      })),
    }));
    const all = text ? [{ entries: [{ key: 'all', icon: <ArrowRight size={16} />, label: `All results for “${q.trim()}”`, go: go(`/search?q=${encodeURIComponent(q.trim())}`) }] }] : [];
    const wide = () => {
      // The first result from elsewhere is the next one to open.
      setActive(pages.length + found.reduce((n, g) => n + g.entries.length, 0));
      askOthers();
    };
    const wider = others > 0 ? [{ entries: [{ key: 'others', icon: <Globe size={16} />, label: `Search ${plural(others, 'other graph')}`, go: wide }] }] : [];
    const add = () => {
      close();
      adding?.add({ name: q.trim() });
    };
    const fresh = text && adding && !loading ? [{ entries: [{ key: 'add', icon: <Plus size={16} />, label: `Add “${q.trim()}”`, go: add }] }] : [];
    return [{ entries: pages }, ...found, ...(groups.length ? all : []), ...wider, ...fresh].filter((s) => s.entries.length);
  }, [kinds, groups, loading, adding, text, q, others, server.key, servers.length, navigate, close]);

  const flat = sections.flatMap((s) => s.entries);
  const at = Math.min(active, Math.max(0, flat.length - 1));

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = (at + (e.key === 'ArrowDown' ? 1 : -1) + flat.length) % Math.max(1, flat.length);
      setActive(next);
      document.getElementById(`${listId}-${next}`)?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      flat[at]?.go();
    }
  };

  let i = -1;
  return (
    <>
      <div className="palette-input">
        <Search size={18} aria-hidden />
        <input
          autoFocus
          value={q}
          placeholder="Search"
          aria-label="Search"
          role="combobox"
          aria-expanded={flat.length > 0}
          aria-controls={listId}
          aria-activedescendant={flat.length ? `${listId}-${at}` : undefined}
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
        />
        <Base.Close className="palette-esc">Esc</Base.Close>
      </div>
      <div className="palette-list" role="listbox" id={listId} aria-label="Results" aria-busy={loading}>
        {sections.map((s, n) => (
          <div key={n} role="group" aria-label={s.heading}>
            {s.heading && <div className="menu-heading">{s.heading}</div>}
            {s.entries.map((entry) => {
              i += 1;
              const index = i;
              return (
                <div key={entry.key} id={`${listId}-${index}`} role="option" aria-selected={index === at} className="palette-row" onMouseMove={() => setActive(index)} onClick={entry.go}>
                  <span className="palette-icon">{entry.icon}</span>
                  <span className="menu-label">{entry.label}</span>
                  {entry.id && <PrivateMark id={entry.id} />}
                  {entry.hint && <span className="menu-hint">{entry.hint}</span>}
                </div>
              );
            })}
          </div>
        ))}
        {!flat.some((e) => e.key !== 'others' && e.key !== 'add') && <p className="palette-none">{loading ? 'Searching…' : `Nothing called “${q.trim()}”`}</p>}
      </div>
    </>
  );
}
