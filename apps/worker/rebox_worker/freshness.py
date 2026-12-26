"""Source rechecks and the record behind each successful connector write."""

from __future__ import annotations

import argparse
import json
from collections.abc import Collection, Sequence
from datetime import datetime
from typing import TYPE_CHECKING, Any, Literal

from psycopg.types.json import Jsonb

from .db import Db

if TYPE_CHECKING:
    from psycopg import Connection

    from .connectors.base import Connector, Ctx
    from .models import ClaimWrite, RawRecord


DEFAULT_DAYS = 30
BATCH = 25  # rechecks a run may spend on profiles that nothing else in it reads
Failure = Literal["missing", "limited", "unavailable"]


def refresh_days(ctx: Ctx) -> int:
    """``REBOX_REFRESH_DAYS``: how old a check may get. 0 turns the extra checks off."""
    return max(0, int(ctx.env.get("REBOX_REFRESH_DAYS") or DEFAULT_DAYS))


def save_policy(conn: Connection, connector: Connector, ctx: Ctx, *, running: bool = True) -> None:
    """Tell readers whether this source reads its records again (``connector_state.recheck_days``).

    Only a connector with ``recheck_days(ctx)`` promises that for each record. ``running`` is False for
    one that is turned off or runs only on demand."""
    policy = getattr(connector, "recheck_days", None)
    days = 0 if not running else policy(ctx) if callable(policy) else None
    conn.execute(
        """update connector_state set recheck_days = %(days)s
            where source = %(source)s and recheck_days is distinct from %(days)s""",
        {"days": days, "source": connector.name},
    )


class Rechecks:
    """One run's rechecks of a source's public records: reserve a batch, then say how each one went.

    Use it as a context manager. What was reserved and not tried (a rate limit ended the run, the
    worker was stopped) is given back, so the next run can take it at once. A tried record waits a day.
    Successful checks are recorded by the raw store, when it is handed the record.
    """

    def __init__(self, ctx: Ctx, source: str) -> None:
        self.ctx = ctx
        self.source = source
        self.reserved: list[str] = []
        self.due = 0
        self.at: datetime | None = None

    def __enter__(self) -> Rechecks:
        return self

    def __exit__(self, *_: object) -> None:
        self.release()

    def reserve(self, *, skip: Collection[str] = (), limit: int = BATCH) -> list[str]:
        """The records whose last check is too old, least recently tried first. ``skip`` names those the
        run reads anyway. One attempt a day at most, and never two workers for one record."""
        days = refresh_days(self.ctx)
        if self.ctx.db is None or days <= 0 or limit <= 0:
            return []
        self.at = self.ctx.clock()
        args = {"source": self.source, "days": days, "limit": limit, "now": self.at, "skip": list(skip)}
        due = """layer_id = 'public' and gone_at is null and source = %(source)s
                   and external_id <> all(%(skip)s::text[])
                   and coalesce(checked_at, fetched_at) < %(now)s - make_interval(days => %(days)s)"""
        with self.ctx.db.view() as conn:
            count = conn.execute(f"select count(*) as n from raw_record where {due}", args).fetchone()
            rows = conn.execute(
                f"""with due as (
                     select external_id, greatest(checked_at, fetched_at, attempted_at) as tried
                     from raw_record
                     where {due} and (attempted_at is null or attempted_at < %(now)s - interval '1 day')
                     order by tried, external_id limit %(limit)s for update skip locked
                   ), reserved as (
                     update raw_record r set attempted_at = %(now)s from due d
                      where r.layer_id = 'public' and r.source = %(source)s and r.external_id = d.external_id
                      returning d.external_id, d.tried
                   ) select external_id from reserved order by tried, external_id""",
                args,
            ).fetchall()
        self.due = count["n"] if count else 0
        self.reserved = [r["external_id"] for r in rows]
        self.ctx.add_usage(recheck_due=self.due, recheck_deferred=self.due)
        return list(self.reserved)

    def tried(self, external_id: str, failure: Failure | None = None) -> None:
        """An answer or a failure for one record, reserved or not."""
        if external_id in self.reserved:
            self.reserved.remove(external_id)
            self.ctx.add_usage(recheck_attempted=1, recheck_deferred=-1)
            self.ctx.add_usage(**{f"recheck_{failure or 'checked'}": 1})
        if failure is None or self.ctx.db is None:
            return
        with self.ctx.db.view() as conn:
            conn.execute(
                """update raw_record set failed_at = %s, failure = %s
                    where layer_id = 'public' and source = %s and external_id = %s""",
                (self.ctx.clock(), failure, self.source, external_id),
            )

    def release(self) -> None:
        """Give back what was reserved and not tried."""
        if not self.reserved or self.ctx.db is None:
            return
        with self.ctx.db.view() as conn:
            conn.execute(
                """update raw_record set attempted_at = null
                    where layer_id = 'public' and source = %s and external_id = any(%s)
                      and attempted_at = %s""",
                (self.source, self.reserved, self.at),
            )
        self.reserved = []


def remember_origins(
    db: Db,
    layer: str,
    worker: str,
    records: Sequence[RawRecord],
    accepted: Sequence[tuple[str, ClaimWrite]],
) -> None:
    """Tie each accepted claim to its exact input. Check its contents again in SQL in
    case another writer has changed the fact. Never expose private paths or API URLs."""
    by_id: dict[str, RawRecord] = {}
    ambiguous: set[str] = set()
    for r in records:
        prior = by_id.setdefault(r.external_id, r)
        if prior.content_hash != r.content_hash:
            ambiguous.add(r.external_id)
    rows = []
    for key, claim in accepted:
        if claim.retract or key in ambiguous:
            continue
        rec = by_id[key]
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


# ── CLI: rebox-worker freshness [SOURCE] [--json] ─────────────────────────

RUN_COUNTS = ("due", "attempted", "checked", "missing", "limited", "unavailable", "deferred")


def freshness_report(
    db: Db, source: str | None = None, *, now: datetime | None = None
) -> list[dict[str, Any]]:
    """How old the checks of each source's public records are, and what its last sync did about it.

    ``None`` is unknown: a source without ``recheck_days`` cannot say what is due, and a last run that
    did not recheck anything has no counts."""
    with db.view() as conn:
        rows = conn.execute(
            """select r.source, s.recheck_days, count(*)::int as records,
                      case when s.recheck_days > 0 then count(*) filter (
                        where coalesce(r.checked_at, r.fetched_at) < coalesce(%(now)s, now())
                              - make_interval(days => s.recheck_days))::int end as due,
                      min(coalesce(r.checked_at, r.fetched_at)) as oldest_check,
                      max(coalesce(r.checked_at, r.fetched_at)) as latest_check,
                      count(*) filter (where failed)::int as failing,
                      count(*) filter (where failed and r.failure = 'missing')::int as missing,
                      count(*) filter (where not failed and r.attempted_at
                                       > coalesce(r.checked_at, r.fetched_at))::int as unfinished,
                      s.last_run_at, s.next_run_at, s.last_status, s.last_stats
                 from raw_record r left join connector_state s on s.source = r.source
                cross join lateral (
                  select coalesce(r.failed_at > coalesce(r.checked_at, r.fetched_at), false) as failed) f
                where r.layer_id = 'public' and r.gone_at is null
                  and (%(source)s::text is null or r.source = %(source)s)
                group by r.source, s.source order by r.source""",
            {"source": source, "now": now},
        ).fetchall()
    for r in rows:
        stats = r.pop("last_stats") or {}
        ran = "recheck_due" in stats
        r["last_run"] = {k: int(stats.get(f"recheck_{k}", 0)) for k in RUN_COUNTS} if ran else None
    return rows


def render_report(rows: list[dict[str, Any]]) -> str:
    if not rows:
        return "no public records yet"
    lines = []
    for r in rows:
        days = r["recheck_days"]
        rule = (
            "rechecks unknown: it runs on its own schedule" if days is None
            else "rechecks are off" if days == 0
            else f"rechecked after {days} days"
        )  # fmt: skip
        due = "unknown" if r["due"] is None else r["due"]
        lines += [
            f"{r['source']}: {r['records']} records, {rule}",
            f"  due {due}, failing since their last check {r['failing']} ({r['missing']} missing), "
            f"unfinished {r['unfinished']}",
            f"  checks from {r['oldest_check']:%Y-%m-%d} to {r['latest_check']:%Y-%m-%d}",
        ]
        run = r["last_run"]
        counts = ", ".join(f"{k} {run[k]}" for k in RUN_COUNTS) if run else "no rechecks recorded"
        lines.append(f"  last run ({r['last_status'] or 'never'}): {counts}")
    return "\n".join(lines)


def cmd_freshness(args: argparse.Namespace, settings: Any) -> int:
    with Db(settings.database_url, max_size=1) as db:
        rows = freshness_report(db, args.source)
    print(json.dumps(rows, default=str, indent=1) if args.json else render_report(rows))
    return 0


def add_parser(sub: Any) -> None:
    f = sub.add_parser(
        "freshness", help="how old each source's checks are: due, attempted, checked, deferred"
    )
    f.add_argument("source", nargs="?")
    f.add_argument("--json", action="store_true")
    f.set_defaults(func=cmd_freshness)
