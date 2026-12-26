/**
 * Copying entries to another graph the person is signed in to: where to, who will see them there, and
 * what each one would bring, before anything is written. Only what a visitor can read is copied.
 */
import { CopyPlus } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import type { EntityView } from '../api';
import { privateCounts, type AddTo } from '../lib/audience';
import { addToOn, copyEntries, neighbours, newFacts, planCopy, readPublic, suggests, type Copied, type CopyRow, type Destination } from '../lib/copy';
import { incomingLabel, labelOf } from '../lib/facts';
import { displayName, kindLabel, plural } from '../lib/format';
import { clearCache, useAsync, usePredicates } from '../lib/hooks';
import { openAll } from '../lib/lists';
import { HOME, serverHref } from '../lib/servers';
import { useSession } from '../lib/session';
import { sentence } from '../lib/signin';
import { Avatar, Button, Checkbox, Dialog, Labeled, Select } from '../ui';
import { AudiencePicker } from './Audience';

/** At most this many entries at once, and this many linked ones to choose from. */
const MAX_COPY = 100;
const MAX_LINKED = 50;
/** With more links than this only the ones that are there already start out ticked. */
const TICK_ALL = 12;

/** Whether what is open could be copied somewhere: this graph is public, and there is another one to write to. */
export function useMayCopy(): boolean {
  const { card, lens, server, servers } = useSession();
  return lens === 'me' && card?.access === 'public' && servers.some((s) => s.key !== server.key && !!s.token);
}

/** The last choice in this tab. */
let last: { server: string; to: AddTo } | null = null;

interface Props {
  /** One entry, offered with what it is linked to, or the ticked rows of a table. */
  ids: string[];
  /** The page the person has open, for one entry: it knows what stays behind. */
  open?: EntityView;
  onClose: () => void;
}

export function CopyTo({ ids, open, onClose }: Props) {
  const { server, servers, card } = useSession();
  const { byId: from } = usePredicates();
  const origin = server.key === HOME ? window.location.origin : server.url;
  const wanted = ids.slice(0, MAX_COPY);

  const { data: places, error: noPlaces } = useAsync(`copy-places:${server.key}`, async () => {
    const others = servers.filter((s) => s.key !== server.key && s.token);
    const { shelves } = await openAll(others, { key: server.key, client: null! });
    return shelves.filter((s) => addToOn(s.card).length).map(({ server: at, client, card: theirs }): Destination => ({ server: at, client, card: theirs }));
  }, { cache: false });
  const { data: source, error: noSource } = useAsync(`copy-source:${origin}:${wanted.join()}`, async () => {
    const chosen = await readPublic(origin, wanted);
    const near = open && chosen[0] ? neighbours(chosen[0]).slice(0, MAX_LINKED) : [];
    const linked = await readPublic(origin, near.map((n) => n.entity.id));
    return { chosen, linked, how: new Map(near.map(({ entity, link }) => [entity.id, link.subject.id === entity.id ? incomingLabel(link.predicate, from) : labelOf(link.predicate, from)])) };
  }, { cache: false });

  const [placeKey, setPlaceKey] = useState(last?.server ?? null);
  const place = places?.find((p) => p.server.key === placeKey) ?? places?.[0];
  const options = useMemo(() => (place ? addToOn(place.card) : []), [place]);
  const [picked, setPicked] = useState(last?.to ?? null);
  const to = picked && options.includes(picked) ? picked : (options[0] ?? 'everyone');

  const { data: fresh, error: noPlan } = useAsync(place && source && from.size ? `copy-plan:${place.server.key}:${to}` : null, () => planCopy(place!, to, [...source!.chosen, ...source!.linked], from), { cache: false });
  // While another choice is looked up the last answer stays, so the rows do not jump.
  const shown = useRef(fresh);
  if (fresh) shown.current = fresh;
  const plan = fresh ?? shown.current;
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const [apart, setApart] = useState<Record<string, boolean>>({});
  const [done, setDone] = useState<{ of: number; n: number } | null>(null);
  const [result, setResult] = useState<Copied | null>(null);
  const [error, setError] = useState<string | null>(null);

  const title = open ? `Copy ${displayName(open)} to another graph` : `Copy ${plural(wanted.length, 'entry', 'entries')} to another graph`;
  const failed = noPlaces ?? noSource ?? noPlan;
  if (failed)
    return (
      <Dialog open onOpenChange={onClose} title={title}>
        <p className="field-error" role="alert">
          {sentence(failed)}
        </p>
      </Dialog>
    );
  if (places && !place)
    return (
      <Dialog open onOpenChange={onClose} title={title}>
        <p>None of your other graphs lets you add to it. Sign in to one where you are a member or an editor.</p>
      </Dialog>
    );
  if (source && source.chosen.length === 0)
    return (
      <Dialog open onOpenChange={onClose} title={title}>
        <p>This is private to {card?.name}, so it stays there. Only what everyone can see can be copied to another graph.</p>
      </Dialog>
    );

  const root = (r: CopyRow) => !!source?.chosen.includes(r.view);
  const decision = (r: CopyRow) => `${place?.server.key}:${to}:${r.view.id}:${r.named?.id}`;
  const into = (r: CopyRow) => r.same?.id ?? (r.named && apart[decision(r)] === false ? r.named.id : null);
  const ticked = (r: CopyRow) => !r.blocked && (ticks[r.view.id] ?? (root(r) || !!into(r) || (source?.linked.length ?? 0) <= TICK_ALL));
  const rows = plan?.rows ?? [];
  const items = rows.filter(ticked).map((row) => ({ row, into: into(row) }));
  const unresolved = items.some(({ row }) => row.named && !row.same && apart[decision(row)] === undefined);
  const missing = plan ? [...new Set(items.flatMap(({ row }) => plan.missing(row.view)))].map((p) => labelOf(p, from)) : [];
  const stays = open ? Object.values(privateCounts([...open.facts, ...open.incoming])).reduce((a, b) => a + b, 0) : 0;
  const hidden = source ? wanted.length - source.chosen.length : 0;
  const asking = !!place && suggests(place, to);

  const run = async () => {
    if (!place || !plan || unresolved) return;
    last = { server: place.server.key, to };
    setError(null);
    setDone({ of: items.length, n: 0 });
    try {
      const r = await copyEntries(place, { to, plan, from, items, source: { name: card?.name ?? 'another graph', pageOf: (id) => `${origin}/e/${encodeURIComponent(id)}` } }, (n) => setDone({ of: items.length, n }));
      clearCache();
      setResult(r);
    } catch (err) {
      setError(err instanceof Error && !('status' in err) ? err.message : sentence(err));
    }
    setDone(null);
  };
  if (result && place) return <Outcome result={result} place={place} onClose={onClose} />;

  return (
    <Dialog open onOpenChange={onClose} title={title} width={520}>
      <form
        className="edit-form"
        aria-busy={!fresh}
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <Labeled label="Copy to">
          {(id) => <Select id={id} label="Copy to" placeholder="Looking at your graphs" value={place?.server.key ?? null} onChange={setPlaceKey} options={(places ?? []).map((p) => ({ value: p.server.key, label: p.card.name }))} />}
        </Labeled>
        {place && <AudiencePicker card={place.card} value={to} options={options} onChange={setPicked} />}
        {plan && place && (
          <ul className="copy-rows" aria-label="What is copied">
            {rows.map((r) => (
              <Row
                key={r.view.id}
                row={r}
                how={source?.how.get(r.view.id)}
                ticked={ticked(r)}
                onTick={root(r) && rows.filter(root).length === 1 ? undefined : (on) => setTicks((t) => ({ ...t, [r.view.id]: on }))}
                brings={newFacts(plan, from, r, into(r), to).length}
                apart={apart[decision(r)]}
                onApart={(on) => setApart((a) => ({ ...a, [decision(r)]: on }))}
                place={place.card.name}
              />
            ))}
          </ul>
        )}
        {plan && (
          <p className="muted copy-note">
            {missing.length > 0 && `${place!.card.name} has no field for ${missing.join(', ')}, so that is left out. `}
            {hidden > 0 && `${plural(hidden, `entry is private to ${card?.name} and stays`, `entries are private to ${card?.name} and stay`)} there. `}
            {ids.length > MAX_COPY && `The first ${MAX_COPY} of ${ids.length} are copied. `}
            Only what everyone can see on {card?.name} is copied{stays > 0 ? `; ${plural(stays, 'private fact stays', 'private facts stay')} there` : ''}.
          </p>
        )}
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <div className="edit-actions">
          <Button type="submit" variant="primary" disabled={!fresh || !!done || unresolved || items.length === 0}>
            {done ? `Copying ${Math.min(done.n + 1, done.of)} of ${done.of}` : `${asking ? 'Suggest' : 'Copy'} ${plural(items.length, 'entry', 'entries')}${asking ? '' : FOR[to](place?.card.access)}`}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

const FOR: Record<AddTo, (access: string | undefined) => string> = {
  everyone: (access) => (access === 'private' ? ' for all members' : ' for everyone'),
  team: () => ' for the team',
  me: () => ' for only me',
};

function Row({ row, how, ticked, onTick, brings, apart, onApart, place }: { row: CopyRow; how?: string; ticked: boolean; onTick?: (on: boolean) => void; brings: number; apart?: boolean; onApart: (apart: boolean) => void; place: string }) {
  const { view, same, named, blocked } = row;
  const name = displayName(view);
  return (
    <li data-off={!ticked || undefined}>
      <Checkbox label={`Copy ${name}`} checked={ticked} disabled={!!blocked || !onTick} onChange={(on) => onTick?.(on)} />
      <Avatar entity={view} size={24} />
      <span className="copy-name">
        <b>{name}</b>
        {how && <span className="muted">{how}</span>}
      </span>
      {blocked ? (
        <span className="muted">{blocked === 'identity' ? 'Check conflicting matches first' : blocked === 'kind' ? `${place} has no ${kindLabel(view.kind)}` : 'Has no name'}</span>
      ) : named && !same ? (
        <Select
          size="sm"
          label={`${name} there`}
          placeholder="Same name. Choose…"
          value={apart === undefined ? null : apart ? 'new' : 'same'}
          onChange={(v) => onApart(v === 'new')}
          options={[
            { value: 'same', label: 'Same name there: add to it' },
            { value: 'new', label: 'Someone or something else: add new' },
          ]}
        />
      ) : (
        <span className="muted">{same ? `Already there${brings ? `, ${plural(brings, 'new fact')}` : ''}` : `New${brings ? `, ${plural(brings, 'fact')}` : ''}`}</span>
      )}
    </li>
  );
}

function Outcome({ result, place, onClose }: { result: Copied; place: Destination; onClose: () => void }) {
  const [state, setState] = useState<'done' | 'undoing' | 'undone'>('done');
  const [error, setError] = useState<string | null>(null);
  const { created, updated, suggested, problems, first, undo } = result;
  const said = [created && plural(created, 'new entry', 'new entries'), updated && `${plural(updated, 'entry', 'entries')} with something added`].filter(Boolean).join(' and ');
  const title = state === 'undone' ? 'Undone' : suggested ? `Sent to the stewards of ${place.card.name}` : said ? `Copied to ${place.card.name}` : `Nothing new for ${place.card.name}`;
  const takeBack = async () => {
    setState('undoing');
    setError(null);
    try {
      await undo!();
      clearCache();
      setState('undone');
    } catch (err) {
      setError(sentence(err));
      setState('done');
    }
  };
  return (
    <Dialog
      open
      onOpenChange={onClose}
      title={title}
      actions={
        state === 'undone' ? (
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            {undo && (
              <Button disabled={state === 'undoing'} onClick={() => void takeBack()}>
                Undo
              </Button>
            )}
            {first ? (
              <Button variant="primary" onClick={() => window.location.assign(serverHref(place.server.key, `/e/${encodeURIComponent(first)}`))}>
                Open it there
              </Button>
            ) : (
              <Button variant="primary" onClick={onClose}>
                Done
              </Button>
            )}
          </>
        )
      }
    >
      <p>{state === 'undone' ? `${place.card.name} is as it was before.` : said ? `${said.charAt(0).toUpperCase()}${said.slice(1)}. Each says where it was copied from.` : 'It knew all of this already.'}</p>
      {state !== 'undone' && problems.length > 0 && (
        <ul className="copy-problems">
          {problems.map((p, i) => (
            <li key={i}>
              <b>{p.name}</b>: {p.message}
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </Dialog>
  );
}

/** For the ticked rows of a table. */
export function CopyMany({ ids }: { ids: ReadonlySet<string> }) {
  const may = useMayCopy();
  const [chosen, setChosen] = useState<string[] | null>(null);
  if (!may) return null;
  return (
    <>
      <Button variant="frame" size="sm" icon={<CopyPlus size={15} />} onClick={() => setChosen([...ids])}>
        Copy to
      </Button>
      {chosen && (
        <CopyTo
          ids={chosen}
          onClose={() => setChosen(null)}
        />
      )}
    </>
  );
}
