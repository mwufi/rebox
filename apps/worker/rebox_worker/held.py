"""Settle one held person (CONTRACTS §8, "Held people").

The resolver holds a person it cannot tell apart (``held_identity``) and writes nothing about them.
A steward then says who it is (``POST /v0/admin/held/:id``), and this applies it to that one record,
through the normal extract, resolver and claims writer:

1. Check that the question is still the one that was answered: the stored record is the same
   version, and it points at the same candidates. If not, ask again and write nothing.
2. Write the record with this person on an entry of their own.
3. Tell the API (``POST /internal/held/:id/written``). It joins that entry to the chosen one under
   the reviewer's name, or leaves it apart, and closes the question.

Each step can be repeated, so a run that was interrupted is simply run again: the entry's id and the
claims' keys follow from the record. No fact is ever written to the chosen entry itself, which is
why a split is enough to undo the decision.
"""

from __future__ import annotations

import logging
from dataclasses import replace
from typing import Any

from .connectors import UnknownConnector, get_connector
from .connectors.base import Connector
from .models import RawRecord
from .pipeline import Deps, Stats, _runs, _source_lock, _write_records
from .resolve import PersonKey, Resolver, _canonicalize

log = logging.getLogger(__name__)


def settle(deps: Deps, held_id: int, *, connector: Connector | None = None) -> Stats:
    """Apply what was decided about ``held_id``. Does nothing unless it is waiting for that."""
    stats = Stats()
    row = _load(deps, held_id)
    if row is None or row["status"] != "decided":
        return stats
    try:
        connector = connector or get_connector(row["source"])
    except UnknownConnector:
        _ask_again(deps, row, "This server no longer has the source.")
        return stats
    with _source_lock(deps, connector.name):
        row = _load(deps, held_id)  # a sync may just have replaced the record
        if row is None or row["status"] != "decided":
            return stats
        rec = deps.raw.for_layer(connector.layer).latest(connector.name, row["external_id"])
        if rec is None or rec.content_hash != row["content_hash"]:
            _ask_again(deps, row, "The record has changed since.")
            return stats
        person: PersonKey = (rec.external_id, row["fingerprint"])
        resolver = Resolver(deps.db, source=connector.name, layer=connector.layer)
        items = [(rec.external_id, c) for c in connector.extract(rec)]
        now = resolver.resolve(items, {rec.external_id: rec.content_hash})
        if why := _doubt(deps, row, now.people.get(person)):
            _ask_again(deps, row, why, now.people.get(person, ()))
            return stats
        _write(deps, connector, resolver, rec, {person: row["entity_id"]}, stats)
        with deps.db.view() as conn:
            made = _canonicalize(conn, [row["entity_id"]])
        if not made:  # e.g. somebody who was removed on request (CONTRACTS §20)
            _ask_again(deps, row, "The server refused these facts.")
            return stats
        status = deps.client.held_written(held_id)
        log.info("%s: held person %d of %s is %s", connector.name, held_id, rec.external_id, status)
    return stats


def _load(deps: Deps, held_id: int) -> dict[str, Any] | None:
    # Only what was made from public layers: a steward sees nothing else, so nobody could have decided.
    with deps.db.view() as conn:
        return conn.execute(
            "select * from held_identity where id = %s and layer_id = 'public'", (held_id,)
        ).fetchone()


def _doubt(deps: Deps, row: dict[str, Any], found: tuple[str, ...] | None) -> str | None:
    """Why the decision no longer answers the question. ``found``: who the record points at now."""
    if found is None:
        return "The record no longer names this person."
    target, own = row["target"], row["entity_id"]
    with deps.db.view() as conn:
        root = {i: c.id for i, c in _canonicalize(conn, {*row["candidates"], *found, own}).items()}
        if target is not None:
            if target not in root:
                return "The chosen entry is gone."
            parted = conn.execute(
                """select 1 from merge_log where op = 'split' and at > %s
                      and (from_id = any(%s::text[]) or into_id = any(%s::text[])) limit 1""",
                (row["decided_at"], [target, root[target]], [target, root[target]]),
            ).fetchone()
            if parted:
                return "The chosen entry has been split since."
    points_at = {root[i] for i in found if i in root}
    known = {root[i] for i in row["candidates"] if i in root}
    mine = root.get(own)  # already written when an earlier run was interrupted
    if points_at - known - {mine}:
        return "The record now also points at somebody else."
    if target is not None and mine not in points_at and root[target] not in points_at:
        return "The record no longer points at the chosen entry."
    return None


def _ask_again(deps: Deps, row: dict[str, Any], why: str, candidates: tuple[str, ...] = ()) -> None:
    """Back to the reviewer, with the reason and the ``candidates`` there are now."""
    log.info("held person %d of %s: asked again. %s", row["id"], row["external_id"], why)
    with deps.db.view() as conn:
        ids = sorted(candidates or row["candidates"])
        conn.execute(
            """with asked as (
                 select id from review_item where status = 'open' and kind = 'ambiguous_match'
                    and layer_id = 'public' and entity_ids = %(ids)s::text[] order by id desc limit 1
               ), made as (
                 insert into review_item (kind, entity_ids, reason, evidence)
                 select 'ambiguous_match', %(ids)s::text[], %(why)s, '[]' where not exists (select from asked)
                 returning id
               )
               update held_identity set status = 'open', target = null, decided_by = null,
                      decided_at = null, note = %(why)s, candidates = %(ids)s::text[],
                      review_id = (select id from asked union all select id from made)
                where id = %(id)s and status = 'decided'""",
            {"ids": ids, "why": why, "id": row["id"]},
        )


def _write(
    deps: Deps,
    connector: Connector,
    resolver: Resolver,
    rec: RawRecord,
    settle_as: dict[PersonKey, str],
    stats: Stats,
) -> None:
    ctx = replace(deps.ctx, db=deps.ctx.db or deps.db, usage=stats.usage)
    with _runs(deps, connector, ctx, "replay", stats) as runs:
        stats.fetched = 1
        _write_records(connector, deps, resolver, [rec], stats, runs, settle=settle_as)
