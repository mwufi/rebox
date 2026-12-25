/** What is known about an entry: field, value, source. */
import type { Fact } from '../api';
import { spaceOfLayer } from '../lib/audience';
import { labelOf, type FactGroup } from '../lib/facts';
import { YEARLIKE, contactHref, dayText, formatText, hrefFor, valueText } from '../lib/format';
import { usePredicates } from '../lib/hooks';
import { Rating } from '../ui';
import { EditButton } from './Editing';
import { SourceButton } from './Source';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A value as short text. Objects read as "key: value · key: value", never as raw JSON; URLs lose their scheme. */
export function attrText(v: unknown): string {
  if (Array.isArray(v)) return v.map(attrText).filter(Boolean).join(', ');
  if (isRecord(v)) {
    return Object.entries(v)
      .filter(([, x]) => x !== null && x !== undefined && x !== '')
      .map(([k, x]) => `${k}: ${attrText(x)}`)
      .join(' · ');
  }
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return dayText(v);
  if (typeof v === 'string') return v.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
  return valueText(v);
}

function Value({ fact }: { fact: Fact }) {
  const { byId } = usePredicates();
  const meta = byId.get(fact.predicate)?.meta;
  if (meta?.format === 'rating') return <Rating value={Number(fact.value)} label={labelOf(fact.predicate, byId)} />;
  if (meta?.format === 'email' || meta?.format === 'phone') return <a className="said" href={contactHref(meta.format, String(fact.value))}>{String(fact.value)}</a>;
  const formatted = formatText(meta, fact.value);
  if (formatted) return <span className="said">{formatted}</span>;
  if (typeof fact.value === 'number') return <span className="said">{fact.value.toLocaleString('en-US', { useGrouping: !YEARLIKE.test(fact.predicate), maximumFractionDigits: 20 })}</span>;
  const text = attrText(fact.value);
  const href = hrefFor(fact.predicate, fact.value);
  if (href) {
    return (
      <a className="said" href={href} target="_blank" rel="noopener noreferrer nofollow">
        {text}
      </a>
    );
  }
  return <span className="said">{text}</span>;
}

export function FactList({ groups }: { groups: FactGroup[] }) {
  return (
    <dl className="fact-list">
      {groups.map((g) => (
        <div key={g.predicate}>
          <dt>{g.label}</dt>
          {g.facts.map((f) => (
            <dd key={`${f.layer}|${attrText(f.value)}`} data-space={spaceOfLayer(f.layer) ?? undefined}>
              <Value fact={f} />
              <EditButton fact={f} />
              <SourceButton fact={f} />
            </dd>
          ))}
        </div>
      ))}
    </dl>
  );
}
