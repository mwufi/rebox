"""Source rechecks and the record behind each successful connector write."""

from __future__ import annotations

from collections.abc import Sequence
from typing import TYPE_CHECKING

from psycopg.types.json import Jsonb

if TYPE_CHECKING:
    from .connectors.base import Ctx
    from .db import Db
    from .models import ClaimInput, ClaimWrite, RawRecord


def stale_records(ctx: Ctx, source: str, *, limit: int = 25) -> list[str]:
    """Reserve a small batch on the existing connector schedule. One attempt per day at most."""
    days = int(ctx.env.get("REBOX_REFRESH_DAYS") or "30")
    if ctx.db is None or days <= 0 or limit <= 0:
        return []
    with ctx.db.view() as conn:
        rows = conn.execute(
            """with due as (
                 select external_id, coalesce(checked_at, fetched_at) as checked
                 from raw_record
                 where layer_id = 'public' and source = %(source)s
                   and coalesce(checked_at, fetched_at) < now() - make_interval(days => %(days)s)
                   and (attempted_at is null or attempted_at < now() - interval '1 day')
                 order by checked, external_id limit %(limit)s for update skip locked
               ), reserved as (
                 update raw_record r set attempted_at = now() from due d
                  where r.layer_id = 'public' and r.source = %(source)s and r.external_id = d.external_id
                  returning d.external_id, d.checked
               ) select external_id from reserved order by checked, external_id""",
            {"source": source, "days": days, "limit": limit},
        ).fetchall()
    return [r["external_id"] for r in rows]


def remember_origins(
    db: Db,
    layer: str,
    worker: str,
    records: Sequence[RawRecord],
    items: Sequence[tuple[str, ClaimInput]],
    accepted: Sequence[ClaimWrite],
) -> None:
    """Tie a claim to its input without modifying the graph or the worker's raw data.

    A shared source_ref (e.g. an org in many user profiles) is not enough to infer the
    document. Skip ambiguous refs and any versions changed since the write was accepted.
    Never expose private storage paths or API URLs.
    """
    refs: dict[str, set[str]] = {}
    for external_id, c in items:
        refs.setdefault(c.source_ref, set()).add(external_id)
    by_id = {r.external_id: r for r in records}
    rows = []
    for claim in accepted:
        keys = refs.get(claim.source_ref)
        if not keys or len(keys) != 1 or claim.retract:
            continue
        rec = by_id[next(iter(keys))]
        url = rec.url if rec.source in {"github", "wikidata", "hn"} else None
        rows.append(
            {
                "ref": claim.source_ref,
                "subject": claim.subject_id,
                "predicate": claim.predicate,
                "object": claim.object_id or "",
                "episode": (
                    claim.value.get("episode", "") if claim.object and isinstance(claim.value, dict) else ""
                ),
                "value": claim.value,
                "valid_from": claim.valid_from,
                "valid_to": claim.valid_to,
                "evidence": [e.to_request() for e in claim.evidence] if claim.evidence else None,
                "source": rec.source,
                "external_id": rec.external_id,
                "content_hash": rec.content_hash,
                "seen": rec.fetched_at.isoformat(),
                "url": url,
            }
        )
    if not rows:
        return
    with db.view(also=() if layer.startswith("public/") else (layer,)) as conn:
        conn.execute(
            """insert into claim_origin (claim_id, layer_id, version_at, source, external_id,
                                         content_hash, observed_at, source_url)
               select distinct on (c.id) c.id, c.layer_id, c.updated_at, x.source, x.external_id,
                      x.content_hash, x.seen, x.url
                 from jsonb_to_recordset(%s::jsonb) as x(ref text, subject text, predicate text,
                      object text, episode text, source text, external_id text, content_hash text,
                      seen timestamptz, url text, value jsonb, evidence jsonb,
                      valid_from timestamptz, valid_to timestamptz)
                 join claim c on c.layer_id = %s and c.source_ref = x.ref and c.subject = x.subject
                   and c.predicate = x.predicate and coalesce(c.object_id,'') = x.object
                   and rebox_episode(c.object_id, c.value) = x.episode
                   and c.worker_id = %s and not c.retract
                   and (c.value, c.valid_from, c.valid_to, c.evidence)
                       is not distinct from (x.value, x.valid_from, x.valid_to, x.evidence)
                order by c.id, x.seen desc
               on conflict (claim_id) do update set
                 version_at = excluded.version_at, source = excluded.source,
                 external_id = excluded.external_id,
                 content_hash = excluded.content_hash, observed_at = excluded.observed_at,
                 source_url = excluded.source_url
               where claim_origin.observed_at <= excluded.observed_at""",
            (Jsonb(rows), layer, worker),
        )
