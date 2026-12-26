# ruff: noqa: E501  (invented records and facts read better on one line)
"""The Cosign connector against a made-up Cosign: what it says, what it leaves out, and what it takes
back. The last test runs the whole loop with two real servers, a public graph and a firm's that follows it."""

from __future__ import annotations

import os
import subprocess
import time
from collections.abc import Callable, Iterator
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import psycopg
import pytest
from fake_writer import FakeWriter
from psycopg.rows import dict_row
from test_provenance import API_DIR, REPO, _free_port

from rebox_worker import pipeline
from rebox_worker.client import ClaimsClient
from rebox_worker.connectors.base import Ctx, is_enabled
from rebox_worker.connectors.cosign import Cosign, keep
from rebox_worker.db import Db
from rebox_worker.models import RawRecord
from rebox_worker.pipeline import Deps, WithdrawalsRefused, run_replay, run_sync
from rebox_worker.rawstore import FileRawStore

from .made_up_cosign import GULL, URL, WORLD, MadeUpCosign, org

DAY = timedelta(days=1)
TABLES = "claim, entity, change, connector_state, raw_record, resolution_log, review_item, run, worker"


class Clock:
    def __init__(self) -> None:
        self.now = datetime(2026, 12, 1, 3, tzinfo=UTC)

    def __call__(self) -> datetime:
        return self.now


def make_db(name: str) -> tuple[str, str]:
    made = subprocess.run(
        [str(REPO / "scripts" / "test-db.sh"), name], check=True, capture_output=True, text=True
    )
    owner_url, app_url = made.stdout.split()
    return owner_url, app_url


@pytest.fixture(scope="module")
def graph() -> tuple[str, str]:
    """A database of its own, with the words of the template "Companies and products"."""
    urls = make_db("s2_cosign")
    with psycopg.connect(urls[0], autocommit=True) as conn:
        for t in ("venture", "market"):
            conn.execute((REPO / "db" / "templates" / f"{t}.sql").read_text())
    return urls


@pytest.fixture
def sql(graph) -> Iterator[Callable[..., list[dict[str, Any]]]]:
    with psycopg.connect(graph[0], autocommit=True, row_factory=dict_row) as conn:
        conn.execute(f"truncate {TABLES} restart identity cascade")
        yield lambda q, *args: conn.execute(q, args or None).fetchall()


@pytest.fixture
def there() -> MadeUpCosign:
    return MadeUpCosign()


@pytest.fixture
def night(graph, sql, there, tmp_path) -> Iterator[Callable[..., pipeline.Stats]]:
    """One night's run, a day after the last."""
    writer = FakeWriter(graph[1]).start()
    clock = Clock()
    with Db(graph[1], max_size=4) as db:
        client = ClaimsClient(writer.url, writer.token, backoff_s=0.01, max_backoff_s=0.05)
        ctx = Ctx(env={"COSIGN_URL": URL}, clock=clock)
        deps = Deps(db=db, raw=FileRawStore(tmp_path / "raw", db), client=client, ctx=ctx)

        def run(after: timedelta = DAY, *, limit: int | None = None, **kw: Any) -> pipeline.Stats:
            clock.now += after
            there.read.clear()
            return run_sync(bot(there), replace(deps, ctx=replace(ctx, limit=limit)), **kw)

        run.deps = deps  # type: ignore[attr-defined]
        yield run
        client.close()
    writer.stop()


def bot(there: MadeUpCosign) -> Cosign:
    return Cosign(transport=there.transport, sleep=lambda s: None)


FACTS = """
select n.value_text as subject, c.predicate, coalesce(o.value_text, c.value_text) as value
  from claim c
  join lateral (select value_text from claim where subject = c.subject and predicate = 'name' and not retract limit 1) n on true
  left join lateral (select value_text from claim where subject = c.object_id and predicate = 'name' and not retract limit 1) o on true
 where not c.retract
"""


def facts(sql) -> set[tuple[str, str, str]]:
    return {(r["subject"], r["predicate"], r["value"]) for r in sql(FACTS)}


# ── what it says ──


def test_is_off_until_told_where_to_read_and_never_reads_the_real_one():
    assert not is_enabled(Cosign(), Ctx(env={}))
    assert is_enabled(Cosign(), Ctx(env={"COSIGN_URL": URL}))
    for real in ("https://cosign.co", "https://api.cosign.co/x", "https://COSIGN.CO/"):
        with pytest.raises(RuntimeError, match="written permission"):
            next(Cosign(transport=MadeUpCosign().transport).fetch(Ctx(env={"COSIGN_URL": real}), None))


def test_companies_rounds_firms_and_products(night, sql):
    stats = night()
    assert (stats.fetched, stats.rejected, stats.review, stats.extract_errors) == (4, 0, 0, 0)
    got = facts(sql)
    tallow = {(p, v) for s, p, v in got if s == "Tallow Robotics"}
    assert tallow == {
        ("name", "Tallow Robotics"), ("cosign_id", "orgtallow"), ("company_type", "Company"),
        ("description", "Tallow Robotics in one line"), ("founded_year", "2021"), ("company_size", "11-50"),
        ("industry", "Robotics"), ("website", "https://tallow-robotics.example"), ("domain", "tallow-robotics.example"),
        ("x_handle", "tallow_robotics"), ("linkedin", "https://linkedin.com/company/tallow-robotics"),
        ("based_in", "Chicago"), ("raised", "Tallow Robotics Series A"), ("raised", "Tallow Robotics Seed"),
        ("makes", "Tallowarm"),
    }  # fmt: skip
    a = {(p, v) for s, p, v in got if s == "Tallow Robotics Series A"}
    assert {("stage", "Series A"), ("amount", "18000000"), ("valuation", "90000000"), ("valuation_basis", "Post-money"),
            ("post_money", "90000000"), ("announced", "2026-03-01")} <= a  # fmt: skip
    seed = {p: v for s, p, v in got if s == "Tallow Robotics Seed"}
    assert seed["valuation_basis"] == "Not stated" and "post_money" not in seed
    assert {
        ("Fernhill Partners", "company_type", "Investment firm"),
        ("Fernhill Partners", "led", "Tallow Robotics Series A"),
        ("Gullwing Capital", "took_part_in", "Tallow Robotics Series A"),
        ("Gullwing Capital", "invested_in", "Wick Data"),
        ("Tallowarm", "built_with", "Wickdb"),
        ("Wickcloud", "part_of_product", "Wickdb"),
        ("Wick Data Tender", "stage", "Tender offer"),
    } <= got
    # Euros do not go into a field of dollars, and a round that was called off is not one.
    assert not {p for s, p, _ in got if s == "Wick Data Tender"} & {"amount", "valuation", "valuation_basis"}
    assert not any(s == "Wick Data Seed" for s, _, _ in got)
    # One entry for each thing, whoever mentions it: 4 companies, 3 rounds, 3 products, 1 city.
    assert sql("select count(*) as n from entity")[0]["n"] == 11
    # Every fact says where it is from, a round's also where Cosign had it from.
    assert not sql("select 1 from claim where evidence is null")
    [proof] = sql("select evidence from claim where predicate = 'amount' and value = '18000000'")
    assert [e["url"] for e in proof["evidence"]] == [
        f"{URL}/tallow-robotics",
        "https://news.example/rndtallowa",
    ]


def test_people_and_everything_else_is_not_even_stored(night, there, sql, tmp_path):
    there.companies["/wick-data"]["profile"]["reputation"] = 7
    night()
    stored = "".join(f.read_text() for f in (tmp_path / "raw").rglob("*.json"))
    assert "Wick Data" in stored
    assert "Nobody" not in stored and "reputation" not in stored
    assert sql("select count(*) as n from entity where kind = 'person'")[0]["n"] == 0


def test_two_companies_with_one_website_stay_two(night, there, sql):
    twin = org("orgtwin", "Wick Data Labs")
    twin["websiteUrl"] = there.companies["/wick-data"]["profile"]["websiteUrl"]
    there.companies["/wick-data-labs"], there.updated["/wick-data-labs"] = {"profile": twin}, 1
    night()
    ids = sql(
        "select distinct subject from claim where predicate = 'cosign_id' and value_text in ('orgwick', 'orgtwin')"
    )
    assert len(ids) == 2


# ── what it reads again, and takes back ──


def test_a_second_night_reads_only_the_directory(night, there, sql):
    night()
    before = sql("select count(*) as claims, max(updated_at) as at from claim")
    changes = sql("select count(*) as n from change")
    stats = night()
    assert there.read == [] and stats.fetched == 0
    assert sql("select count(*) as claims, max(updated_at) as at from claim") == before
    assert sql("select count(*) as n from change") == changes
    # After a month each one is read again, changed or not.
    night(timedelta(days=31))
    assert sorted(there.read) == sorted(WORLD)


def test_what_a_profile_no_longer_says_is_withdrawn_and_only_that(night, there, sql):
    night()
    before = facts(sql)
    tallow = there.edit("/tallow-robotics")
    tallow["profile"]["tagline"] = "Arms for hire"
    tallow["rounds"].pop()  # the seed round was a mistake
    tallow["profile"]["sections"][0]["items"][1]["detail"] = "Boston, MA"
    tallow["profile"]["sections"][3]["items"].pop()  # Gullwing did not invest after all
    stats = night()
    assert there.read == ["/tallow-robotics"]
    after = facts(sql)
    assert after - before == {
        ("Tallow Robotics", "description", "Arms for hire"), ("Tallow Robotics", "based_in", "Boston"),
        ("Boston", "name", "Boston"), ("Boston", "wikidata", "Q100"),
    }  # fmt: skip
    assert {(s, p) for s, p, _ in before - after if s != "Tallow Robotics Seed"} == {
        ("Tallow Robotics", "description"), ("Tallow Robotics", "based_in"), ("Tallow Robotics", "raised"),
        ("Fernhill Partners", "took_part_in"), ("Gullwing Capital", "invested_in"),
        ("Chicago", "name"), ("Chicago", "wikidata"),
    }  # fmt: skip
    assert not any(s == "Tallow Robotics Seed" for s, _, _ in after)
    assert ("Gullwing Capital", "invested_in", "Wick Data") in after
    assert stats.usage["withdrawn"] > 0
    assert "withdrawn" not in night().usage  # and that was that


def test_a_company_goes_after_it_was_missed_twice(night, there, sql):
    night()
    there.remove("/tallow-robotics")
    night()
    assert ("Tallow Robotics", "name", "Tallow Robotics") in facts(sql)
    night(timedelta(minutes=5))  # a retry is not a second night
    assert ("Tallow Robotics", "name", "Tallow Robotics") in facts(sql)
    assert there.read == []
    assert night().usage["gone"] == 1
    after = facts(sql)
    assert not any("Tallow" in s or "Tallow" in v for s, _, v in after)
    # What others say about its firms and tools stays, with their names.
    assert {("Fernhill Partners", "name", "Fernhill Partners"), ("Gullwing Capital", "invested_in", "Wick Data"),
            ("Wick Data", "makes", "Wickdb")} <= after  # fmt: skip
    # Nothing brings it back from the archive...
    run_replay(bot(there), night.deps)
    assert facts(sql) == after
    # ...but it can come back by itself, with the very same words.
    there.companies["/tallow-robotics"], there.updated["/tallow-robotics"] = WORLD["/tallow-robotics"], 1
    night()
    assert ("Tallow Robotics", "makes", "Tallowarm") in facts(sql)


def test_a_gap_in_the_directory_or_a_new_address_takes_nothing(night, there, sql):
    night()
    before = facts(sql)
    there.hidden.add("/wick-data")
    there.companies["/tallow"] = there.companies.pop("/tallow-robotics")
    there.updated["/tallow"] = there.updated.pop("/tallow-robotics") + 1
    for _ in range(3):
        assert "gone" not in night().usage
    assert facts(sql) == before


def test_a_limited_run_misses_nothing(night, there, sql):
    night()
    there.remove("/wick-data")
    for _ in range(3):
        night(limit=1)
    assert ("Wick Data", "name", "Wick Data") in facts(sql)


def test_too_much_at_once_waits_for_a_person(night, there, sql, monkeypatch):
    monkeypatch.setattr(pipeline, "WITHDRAW_FREE", 5)
    night()
    before = facts(sql)
    for path in ("/tallow-robotics", "/wick-data"):
        there.remove(path)
    night()
    for _ in range(2):  # it does not wear down by trying again
        with pytest.raises(WithdrawalsRefused, match="--withdraw-all"):
            night()
        assert facts(sql) == before
    [state] = sql("select last_status from connector_state where source = 'cosign'")
    assert state["last_status"].startswith("error: WithdrawalsRefused")
    night(withdraw_all=True)
    assert {s for s, _, _ in facts(sql)} == {"Fernhill Partners", GULL[1]}


def test_a_run_that_breaks_off_leaves_the_rest_for_the_next(night, there, sql, monkeypatch):
    night()
    there.edit("/tallow-robotics")["products"].clear()
    with monkeypatch.context() as m:
        m.setattr(pipeline, "_withdraw", lambda *a, **k: 1 / 0)
        with pytest.raises(ZeroDivisionError):
            night()
    assert ("Tallow Robotics", "makes", "Tallowarm") in facts(sql)
    night()
    assert there.read == []
    assert ("Tallow Robotics", "makes", "Tallowarm") not in facts(sql)


def test_extract_refs_begin_with_the_record():
    for answer in WORLD.values():
        payload = keep(answer)
        claims = Cosign().extract(RawRecord.new("cosign", "x", payload, url=f"{URL}/x"))
        assert all(c.source_ref.startswith(f"cosign:company:{payload['profile']['id']}:") for c in claims)
        assert len({c.source_ref for c in claims}) == len(claims)


# ── the whole loop: bot, public graph, a firm's server that follows it ──


class Server:
    def __init__(self, urls: tuple[str, str], **env: str) -> None:
        self.owner_url, self.app_url = urls
        port = _free_port()
        self.url = f"http://localhost:{port}"
        self.proc = subprocess.Popen(
            [str(API_DIR / "node_modules" / ".bin" / "tsx"), "src/server.ts"],
            cwd=API_DIR,
            env={**os.environ, "DATABASE_URL": self.app_url, "PORT": str(port), "INGEST_TOKEN": "test-ingest-token",
                 "ADMIN_TOKEN": "test-admin-token", "REBOX_ENV": "dev", "REBOX_ORIGINS": self.url, **env},
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )  # fmt: skip
        self.http = httpx.Client(base_url=self.url, timeout=20, trust_env=False)

    def ready(self) -> None:
        def up() -> bool:
            try:
                return self.http.get("/health").status_code == 200
            except httpx.TransportError:
                return False

        until(up, 60)

    def ask(self, method: str, path: str, token: str = "test-admin-token", **body: Any) -> Any:
        r = self.http.request(method, path, json=body or None, headers={"Authorization": f"Bearer {token}"})
        assert r.status_code < 300, (method, path, r.status_code, r.text)
        return r.json() if r.content else None

    def account(self, id: str, role: str) -> str:
        return self.ask("POST", "/v0/admin/users", id=id, name=id, role=role)["token"]

    def find(self, name: str, token: str) -> str | None:
        hits = self.ask("GET", f"/v0/search?q={name.replace(' ', '%20')}", token)
        return next((h["id"] for h in hits if h["name"] == name), None)

    def said(self, id: str, token: str) -> set[tuple[str, Any]]:
        r = self.http.get(f"/v0/entities/{id}", headers={"Authorization": f"Bearer {token}"})
        if r.status_code == 404:
            return set()
        return {
            (f["predicate"], (f.get("object") or {}).get("name") or f["value"]) for f in r.json()["facts"]
        }

    def stop(self) -> None:
        self.http.close()
        self.proc.terminate()
        self.proc.wait(timeout=10)


def until(ok: Callable[[], Any], seconds: float = 30) -> Any:
    end = time.monotonic() + seconds
    while not (got := ok()):
        assert time.monotonic() < end, "it did not happen in time"
        time.sleep(0.1)
    return got


@pytest.fixture
def servers() -> Iterator[tuple[Server, Server]]:
    if not (API_DIR / "node_modules" / ".bin" / "tsx").exists():
        pytest.skip("apps/api/node_modules not installed (pnpm install)")
    both = [Server(make_db("s2_loop_public"), REBOX_NAME="Open Market")]
    both.append(Server(make_db("s2_loop_firm"), REBOX_NAME="Firm", REBOX_ACCESS="private"))
    try:
        for s in both:
            s.ready()
        yield both[0], both[1]
    finally:
        for s in both:
            s.stop()


def test_a_firm_follows_and_sends_a_correction_back(servers, there, tmp_path):
    public, firm = servers
    public.ask("POST", "/v0/admin/template", id="market")
    steward, guest = public.account("steward", "steward"), public.account("firm", "member")
    boss = firm.account("boss", "owner")
    guest_key = public.ask("POST", "/v0/me/apps", guest, name="Firm", edits="suggest")["key"]
    clock = Clock()

    with Db(public.app_url, max_size=4) as db:
        client = ClaimsClient(public.url, "test-ingest-token", backoff_s=0.01, max_backoff_s=0.05)
        ctx = Ctx(env={"COSIGN_URL": URL}, clock=clock)
        deps = Deps(db=db, raw=FileRawStore(tmp_path / "raw", db), client=client, ctx=ctx)

        def night() -> pipeline.Stats:
            clock.now += DAY
            return run_sync(bot(there), deps)

        first = night()
        assert first.rejected == 0
        copy = "/v0/upstreams/" + firm.ask("POST", "/v0/upstreams", boss, address=public.url)["id"]
        until(lambda: firm.ask("GET", "/v0/upstreams", boss)["upstreams"][0]["state"] == "live")

        # The same entries under the same ids, with the words the firm did not have.
        tallow, wick = firm.find("Tallow Robotics", boss), firm.find("Wick Data", boss)
        assert tallow == public.find("Tallow Robotics", guest)
        assert {("raised", "Tallow Robotics Series A"), ("makes", "Tallowarm"), ("company_type", "Company"),
                ("based_in", "Chicago")} <= firm.said(tallow, boss)  # fmt: skip
        assert ("part_of_product", "Wickdb") in firm.said(firm.find("Wickcloud", boss), boss)
        note = {
            "subject": {"id": tallow},
            "predicate": "description",
            "value": "Met them in May",
            "source_ref": "n",
        }
        firm.ask("POST", "/v0/me/claims", boss, layer="firm/notes", claims=[note])

        # Another run without news changes nothing on either.
        mark = public.ask("GET", "/v0/stats")
        assert night().written == 0
        assert public.ask("GET", "/v0/stats")["claims"] == mark["claims"]

        # A change arrives.
        there.edit("/wick-data")["profile"]["tagline"] = "Candles, but for data"
        night()
        until(lambda: ("description", "Candles, but for data") in firm.said(wick, boss))

        # The firm knows better, says so there, and it shows on both once somebody there agrees.
        firm.ask("PUT", f"{copy}/key", boss, key=guest_key)
        better = {
            "subject": {"id": wick},
            "predicate": "description",
            "value": "A database",
            "source_ref": "n",
        }
        firm.ask("POST", "/v0/me/claims", boss, layer="firm/notes", claims=[better])
        [offer] = firm.ask("GET", f"{copy}/offers?entity={wick}", boss)["offers"]
        body = {"entity": wick, "keys": [offer["key"]], "as": "suggest", "note": "Their site says so"}
        firm.ask("POST", f"{copy}/send", boss, **body)
        assert ("description", "A database") not in public.said(wick, guest)
        [asked] = public.ask("GET", "/v0/suggestions?status=open", steward)["suggestions"]
        public.ask("POST", f"/v0/suggestions/{asked['id']}/accept", steward)
        assert ("description", "A database") in public.said(wick, guest)
        mine = {"subject": wick, "predicate": "description"}
        firm.ask("POST", "/v0/me/forget", boss, layer="firm/notes", claims=[mine])
        until(lambda: ("description", "A database") in firm.said(wick, boss))
        there.edit("/wick-data")["profile"]["tagline"] = "Candles again"
        night()  # and the bot does not talk over a person
        assert ("description", "A database") in public.said(wick, guest)

        # A company that Cosign drops goes from both, but for what the firm wrote itself.
        there.remove("/tallow-robotics")
        night(), night()
        assert public.said(tallow, guest) == set() and public.find("Tallow Robotics", guest) is None
        until(lambda: firm.said(tallow, boss) == {("description", "Met them in May")})
        until(lambda: firm.find("Tallowarm", boss) is None)
        assert public.find("Fernhill Partners", guest) and firm.find("Fernhill Partners", boss)
        client.close()
