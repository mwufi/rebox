"""Rechecks of old GitHub profiles, end to end on made-up answers and a clock that the test sets."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import httpx
import pytest

from rebox_worker import jobs
from rebox_worker.connectors.base import Ctx
from rebox_worker.connectors.github import GitHub
from rebox_worker.connectors.hn import Hn, HttpGiveUp
from rebox_worker.freshness import Rechecks, freshness_report, render_report
from rebox_worker.pipeline import run_sync

START = datetime(2026, 1, 1, tzinfo=UTC)


class World:
    """GitHub as the test says it is now. Nobody is in the search unless ``found`` names them."""

    def __init__(self, deps):
        self.now = START
        self.found: list[str] = []
        self.answers: dict[str, httpx.Response | dict] = {}
        self.asked: list[str] = []
        self.deps = deps
        self.deps.ctx = Ctx(env={"GITHUB_TOKEN": "t"}, db=deps.db, clock=lambda: self.now)

    def reply(self, request: httpx.Request) -> httpx.Response:
        if request.url.path == "/search/users":
            first = "followers:100..149" in request.url.params["q"]
            items = [{"login": x} for x in self.found] if first else []
            return httpx.Response(200, json={"total_count": len(items), "items": items})
        login = request.url.path.rsplit("/", 1)[1]
        self.asked.append(login)
        answer = self.answers.get(login, httpx.Response(404, json={}))
        if isinstance(answer, dict):
            return httpx.Response(200, json={"login": login, "type": "User", **answer})
        return answer

    def sync(self, days: int = 0):
        """The weekly run, ``days`` later."""
        self.now += timedelta(days=days)
        self.asked.clear()
        connector = GitHub(transport=httpx.MockTransport(self.reply), sleep=lambda _: None)
        return run_sync(connector, self.deps)


@pytest.fixture
def world(deps):
    w = World(deps)
    w.found = ["ada", "bo", "cy"]
    w.answers = {x: {"name": x.title(), "location": "San Francisco", "bio": "Builder"} for x in w.found}
    w.sync()
    w.found = []  # they moved away: only the extra pass reads them now
    return w


def raw(owner, login):
    return owner.execute(
        "select * from raw_record where external_id = %s", (f"user:{login}",)
    ).fetchone()  # fmt: skip


def claims(owner):
    return owner.execute(
        "select id, value, valid_to, retract, updated_at from claim"
        " where layer_id = 'public/github' order by id"
    ).fetchall()


RATE_LIMITED = httpx.Response(429, headers={"retry-after": "900"}, json={})


def test_unchanged_answer_moves_only_the_check(world, owner):
    before, origin = claims(owner), owner.execute("select * from claim_origin order by claim_id").fetchall()
    seq = owner.execute("select max(seq) n from change").fetchone()["n"]
    stats = world.sync(days=31)
    row = raw(owner, "ada")
    assert row["fetched_at"] == START and row["checked_at"] == world.now and row["failure"] is None
    assert claims(owner) == before
    assert owner.execute("select * from claim_origin order by claim_id").fetchall() == origin
    assert owner.execute("select max(seq) n from change").fetchone()["n"] == seq
    assert stats.usage == {
        "recheck_due": 3, "recheck_deferred": 0, "recheck_attempted": 3, "recheck_checked": 3, "revisited": 3
    }  # fmt: skip


def test_changed_answer_is_a_new_version(world, owner):
    world.answers["ada"]["bio"] = "Investor"
    world.sync(days=31)
    row = raw(owner, "ada")
    assert row["fetched_at"] == world.now and row["checked_at"] is None and row["attempted_at"] is None
    [bio] = owner.execute(
        """select c.value, o.content_hash from claim c join claim_origin o on o.claim_id = c.id
            where c.source_ref = 'github:user:ada:headline' and o.version_at = c.updated_at"""
    ).fetchall()
    assert bio == {"value": "Investor", "content_hash": row["content_hash"]}


def test_missing_profile_keeps_its_facts_and_ends_nothing(world, owner):
    before = claims(owner)
    del world.answers["bo"]
    stats = world.sync(days=31)
    row = raw(owner, "bo")
    assert (row["failure"], row["failed_at"]) == ("missing", world.now)
    assert row["checked_at"] is None and row["fetched_at"] == START  # not a check
    assert claims(owner) == before and not [c for c in before if c["valid_to"] or c["retract"]]
    assert stats.usage["recheck_missing"] == 1 and stats.usage["recheck_checked"] == 2
    # It comes back: the old failure no longer counts, because the check is later.
    world.answers["bo"] = {"name": "Bo", "location": "San Francisco", "bio": "Builder"}
    world.sync(days=7)
    row = raw(owner, "bo")
    assert row["checked_at"] == world.now > row["failed_at"]


def test_rate_limit_is_a_failure_and_gives_back_the_rest(world, owner):
    world.answers["ada"] = RATE_LIMITED
    with pytest.raises(HttpGiveUp):
        world.sync(days=31)
    assert world.asked == ["ada"]
    assert (raw(owner, "ada")["failure"], raw(owner, "ada")["checked_at"]) == ("limited", None)
    for login in ("bo", "cy"):
        row = raw(owner, login)
        assert (row["attempted_at"], row["failed_at"], row["checked_at"]) == (None, None, None)
    [report] = freshness_report(world.deps.db, "github", now=world.now)
    assert report["last_run"] == {
        "due": 3, "attempted": 1, "checked": 0, "missing": 0, "limited": 1, "unavailable": 0, "deferred": 2
    }  # fmt: skip
    assert report["last_status"].startswith("error: HttpGiveUp")
    # The queue tries again an hour later: the others are read, and the one that failed waits a day.
    world.now += timedelta(hours=1)
    world.sync()
    assert world.asked == ["bo", "cy"]


def test_server_out_of_reach_is_not_a_rate_limit(world, owner):
    world.answers["ada"] = httpx.Response(503, json={})
    with pytest.raises(HttpGiveUp):
        world.sync(days=31)
    assert raw(owner, "ada")["failure"] == "unavailable"


def test_those_that_never_answer_do_not_keep_the_others_waiting(world, owner):
    """The batch is small, and a profile that is gone stays the oldest check there is."""
    del world.answers["ada"]
    world.now += timedelta(days=31)
    with Rechecks(world.deps.ctx, "github") as checks:
        assert checks.reserve(limit=1) == ["user:ada"]
        checks.tried("user:ada", "missing")
    world.now += timedelta(days=7)
    with Rechecks(world.deps.ctx, "github") as checks:
        assert checks.reserve(limit=2) == ["user:bo", "user:cy"]


def test_what_the_search_finds_takes_no_place_in_the_batch(world):
    world.found = ["ada", "bo"]
    stats = world.sync(days=31)
    assert world.asked == ["ada", "bo", "cy"] and stats.usage["recheck_due"] == 1


def test_two_workers_never_reserve_the_same_record(world):
    world.now += timedelta(days=31)
    ctx = world.deps.ctx
    first, second = Rechecks(ctx, "github"), Rechecks(ctx, "github")
    with world.deps.db.view() as conn:  # a third one is in the middle of reserving bo
        conn.execute("select 1 from raw_record where external_id = 'user:bo' for update")
        assert first.reserve(limit=1) == ["user:ada"]
        assert second.reserve() == ["user:cy"]
    # One gives back what it did not try, and nothing of the other's.
    first.release()
    assert Rechecks(ctx, "github").reserve() == ["user:ada", "user:bo"]


def test_extra_checks_can_be_turned_off(world, owner):
    world.deps.ctx = Ctx(env={"GITHUB_TOKEN": "t", "REBOX_REFRESH_DAYS": "0"}, clock=lambda: world.now)
    assert "recheck_due" not in world.sync(days=400).usage and world.asked == []
    assert raw(owner, "ada")["attempted_at"] is None
    [report] = freshness_report(world.deps.db, "github", now=world.now)
    assert (report["recheck_days"], report["due"], report["last_run"]) == (0, None, None)
    assert "rechecks are off" in render_report([report])


def test_policy_follows_what_runs_by_itself(world, owner):
    def policy():
        rows = owner.execute("select source, recheck_days from connector_state order by source").fetchall()
        return {r["source"]: r["recheck_days"] for r in rows}

    connectors = {"github": GitHub(), "hn": Hn()}
    jobs.schedule_due(world.deps.db, connectors, Ctx(env={"GITHUB_TOKEN": "t", "REBOX_REFRESH_DAYS": "14"}))
    assert policy() == {"github": 14, "hn": None}
    jobs.schedule_due(world.deps.db, connectors, Ctx(env={}))  # the token is gone
    assert policy() == {"github": 0, "hn": None}


def test_report_says_what_it_does_not_know(world, owner):
    owner.execute(
        """insert into raw_record (source, external_id, content_hash, store_key, fetched_at)
             values ('hn', 'story:1', 'h', 'k', %s)""",
        (START,),
    )
    world.now += timedelta(days=31)
    github, hn = freshness_report(world.deps.db, now=world.now)
    assert (github["records"], github["due"], github["failing"]) == (3, 3, 0)
    assert (hn["due"], hn["recheck_days"], hn["last_run"]) == (None, None, None)
    text = render_report([github, hn])
    assert "due unknown" in text and "rechecks unknown" in text and "rechecked after 30 days" in text


def test_private_records_are_not_in_the_report(world, owner):
    owner.execute(
        "insert into layer (id, scope, owner, source) values ('user/ann/notes', 'user', 'ann', 'notes')"
    )
    owner.execute(
        """insert into raw_record (layer_id, source, external_id, content_hash, store_key, fetched_at)
             values ('user/ann/notes', 'github', 'user:secret', 'h', 'k', %s)""",
        (START,),
    )
    [report] = freshness_report(world.deps.db, now=world.now)
    assert report["records"] == 3
