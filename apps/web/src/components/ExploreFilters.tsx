import type { ReactNode } from 'react';
import { Input, Select, type SelectOption } from '../ui';
import { EntityPicker } from './EntityPicker';
import { selection, optionOfKind, type Choices, type Values } from '../lib/explore';
import { kindLabel, titled } from '../lib/format';
import { useLists } from '../lib/lists';
import { useSession } from '../lib/session';

type Change = (values: Values, reset?: boolean) => void;
type Props = { p: Values; v: Choices; change: Change };

export function Field({ label, children, size = '' }: { label: string; children: ReactNode; size?: string }) {
  return (
    <div className={`explore-field ${size}`}>
      <span>{label}</span>
      {children}
    </div>
  );
}
const option = (value: string, label: string) => ({ value, label });
const all = (label: string) => option('', label);
const asOptions = (values: string[]) => values.map((s) => option(s, s));

function ListField({ value, change }: { value: string; change: Change }) {
  const { server } = useSession();
  const { lists, loading, error } = useLists();
  const here = lists.filter((l) => l.shelf.server.key === server.key);
  const placeholder = loading ? 'Loading lists…' : here.length ? 'Choose a list' : 'No lists yet';
  return (
    <Field label="List" size="wide">
      <Select
        label="List"
        value={value || null}
        onChange={(list) => change({ list })}
        options={here.map((l) => option(l.id, l.name))}
        placeholder={placeholder}
        disabled={!here.length}
      />
      {error && <span role="alert">{error.message}</span>}
    </Field>
  );
}

export function ExploreFilters({ p, v, change }: Props) {
  const { card, lens } = useSession();
  const { op, preset, stage, rel, predicate, find, edges, target } = selection(p, v);
  const pick = (key: string, label: string, kind?: string, placeholder = 'Search entries') => (
    <Field label={label} size="wide" key={key + (kind ?? '')}>
      <EntityPicker label={label} value={p[key] ?? ''} kind={kind} placeholder={placeholder} onChange={(id) => change({ [key]: id })} />
    </Field>
  );
  const select = (key: string, label: string, options: SelectOption[], value = p[key] ?? '', clear: Values = {}) => (
    <Field label={label} key={key}>
      <Select label={label} value={value} options={options} onChange={(s) => change({ [key]: s, ...clear })} />
    </Field>
  );
  const year = (label: string) => (
    <Field label={label} size="year">
      <Input
        aria-label={label}
        inputMode="numeric"
        maxLength={4}
        placeholder="Any year"
        value={p.year ?? ''}
        onChange={(e) => change({ year: e.target.value.replace(/\D/g, '') })}
      />
    </Field>
  );
  const by = select('rel', op === 'monitor' ? 'Network links' : 'Compare by', v.relations, rel);
  const relation = select(
    'predicate',
    'Relationship',
    v.relations.filter((o) => !['all', 'work', 'network'].includes(o.value)),
    predicate,
    { via: undefined, from: op === 'monitor' ? p.from : undefined },
  );
  const list = p.scope === 'list' || !!p.list;
  const toKind = target?.object_kind ?? undefined;
  const fromKind = target?.subject_kinds.length === 1 ? target.subject_kinds[0] : undefined;
  const entryLabel = (kind: string | undefined) => (kind ? titled(kindLabel(kind, 1)) : 'Entry');
  const works = [all('Books and poems'), ...v.books.map(optionOfKind)];
  if (preset === 'themes' && v.writing.length) works.push(option('author', 'Authors'));
  return (
    <div className="explore-filters" data-op={op} role="group" aria-label="Graph filters">
      {op === 'discover' && (
        <>
          <Field label="Find">
            <Select label="Find" value={preset} options={v.presets} onChange={(next) => change({ op, preset: next }, true)} />
          </Field>
          {preset === 'founders' && (
            <>
              {pick('via', 'Former employer', 'company', 'Any company')}
              <Field label="Previous role">
                <Input
                  aria-label="Previous role"
                  value={p.role ?? ''}
                  maxLength={100}
                  placeholder="Any job title"
                  onChange={(e) => change({ role: e.target.value })}
                />
              </Field>
              {year('Founded since')}
            </>
          )}
          {preset === 'investors' && (
            <>
              {v.rounds.length > 0 &&
                select(
                  'stage',
                  'Funding stage',
                  [
                    option('any', p.via ? 'Any stage' : 'All rounds'),
                    ...asOptions(v.stages),
                    ...(v.has('invested_in') ? [option('direct', 'Direct investments')] : []),
                  ],
                  stage,
                  { show: undefined },
                )}
              {(v.has('raised') || stage === 'direct') && pick('via', 'Backed company', 'company', 'Any company')}
              {select('show', 'Investor type', [
                all('All investors'),
                option('person', 'People'),
                option('company', 'Firms'),
                ...(stage !== 'direct' && v.kinds.includes('fund') ? [option('fund', 'Funds')] : []),
              ])}
            </>
          )}
          {(preset === 'themes' || preset === 'authors') && (
            <>
              {preset === 'themes' ? pick('via', 'Theme', 'concept', 'Any theme') : pick('via', 'Author', 'author', 'Any author')}
              {select('show', 'Show', works)}
            </>
          )}
          {preset === 'entries' && (
            <>
              {select('kind', 'Type', v.kinds.map(optionOfKind), find, { edge: undefined, via: undefined })}
              {!!edges.length &&
                select('edge', 'Relationship', [all('Any relationship'), ...edges.map((e) => option(e.id, e.meta.label ?? e.id))], p.edge, {
                  via: undefined,
                })}
              {p.edge && pick('via', 'Linked to', edges.find((e) => e.id === p.edge)?.object_kind ?? undefined, 'Any entry')}
            </>
          )}
        </>
      )}
      {op === 'overlap' && (
        <>
          {relation}
          {pick('via', entryLabel(toKind), toKind, `Any ${entryLabel(toKind).toLowerCase()}`)}
          {pick('from', entryLabel(fromKind), fromKind, `Any ${entryLabel(fromKind).toLowerCase()}`)}
          {year('During')}
        </>
      )}
      {op === 'monitor' && (
        <>
          {lens === 'me' &&
            card?.you.role === 'user' &&
            select('scope', 'Watch', [option('network', 'Connections'), option('list', 'Saved list')], list ? 'list' : 'network', {
              from: undefined,
              list: undefined,
              rel: undefined,
            })}
          {list ? (
            <ListField value={p.list ?? ''} change={change} />
          ) : (
            <>
              {pick('from', 'Connected to')}
              {by}
              {select('depth', 'Distance', [option('1', 'Direct links'), option('2', 'Up to 2 links')], p.depth ?? '2')}
            </>
          )}
          {relation}
          {select('event', 'Change', [option('ended', 'Ended'), option('started', 'Started'), option('updated', 'Updated')], p.event ?? 'ended')}
          {select(
            'days',
            'When',
            [
              option('7', 'Past week'),
              option('30', 'Past 30 days'),
              option('90', 'Past 90 days'),
              option('365', 'Past year'),
              option('all', 'All dates'),
            ],
            p.days ?? '30',
          )}
        </>
      )}
      {(op === 'shared' || op === 'path' || op === 'similar') && (
        <>
          {pick('from', op === 'similar' ? 'Similar to' : op === 'path' ? 'From' : 'First entry')}
          {op !== 'similar' && pick('to', op === 'path' ? 'To' : 'Second entry')}
          {by}
          {op === 'shared' && select('show', 'Show', [all('All types'), ...v.kinds.map(optionOfKind)])}
          {op === 'path' && select('depth', 'Maximum links', asOptions(['1', '2', '3', '4', '5', '6']), p.depth ?? '4')}
        </>
      )}
    </div>
  );
}
