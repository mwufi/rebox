"""One held person: decided by a reviewer, applied to exactly that version of that record."""

import pytest

from rebox_worker.client import WriterError
from rebox_worker.connectors.example import Example
from rebox_worker.held import settle
from rebox_worker.models import CursorUpdate, RawRecord
from rebox_worker.pipeline import run_replay, run_sync

TALLOW = {"kind": "company", "name": "Tallow", "identity": {"domain": "tallow.example"}}


def sam(label, github, headline, predicate, **more):
    return {
        "id": label,
        "kind": "person",
        "name": "Sam Okoro",
        "identity": {"github": github},
        "attrs": {"headline": headline},
        "context": [{"kind": "company", "identity": TALLOW["identity"]}],
        "edges": [{"predicate": predicate, "entity": TALLOW}],
        **more,
    }


FOUNDER = sam("founder", "sam-okoro-ceo", "Founder", "founded")
ENGINEER = sam("engineer", "sokoro-dev", "Engineer", "worked_at")
LENA = {
    "id": "lena",
    "kind": "person",
    "name": "Lena Brandt",
    "identity": {"x_id": "5550201", "github": "lenab"},
}
LEA = {
    "id": "lea",
    "kind": "person",
    "name": "Lea Brandt",
    "identity": {"x_id": "5550202", "linkedin": "https://linkedin.com/in/lea-b"},
}
MIXED = {
    "id": "mixed",
    "kind": "person",
    "name": "L. Brandt",
    "identity": {"github": "lenab", "linkedin": "https://linkedin.com/in/lea-b"},
    "attrs": {"headline": "Investor"},
}


class Source(Example):
    name = "directory"
    layer = "public/directory"

    def __init__(self, *payloads):
        self.payloads = payloads

    def fetch(self, ctx, cursor):
        for p in self.payloads:
            yield RawRecord.new(self.name, p["id"], p)
        yield CursorUpdate(cursor={})


def held(owner, record="engineer"):
    return owner.execute(
        "select * from held_identity where external_id = %s order by id desc limit 1", (record,)
    ).fetchone()


def decide(owner, row, target):
    """What POST /v0/admin/held/:id writes."""
    owner.execute(
        """update held_identity set status = 'decided', target = %s, decided_by = 'ada', decided_at = now()
            where id = %s""",
        (target, row["id"]),
    )


def who(owner, record):
    """Entry -> what the record says about it, as the graph shows it."""
    out = {}
    for r in owner.execute(
        """select coalesce(m.root, c.subject) as id, c.predicate, count(*) as n
             from claim c left join entity_merge m on m.member = c.subject
            where c.source_ref like %s and c.subject like '%%:person:%%' and not c.retract group by 1, 2""",
        (f"directory:{record}:%",),
    ):
        out.setdefault(r["id"], {})[r["predicate"]] = r["n"]
    return out


WHOLE = {"name": 1, "github": 1, "headline": 1, "worked_at": 1}


@pytest.fixture
def two(deps, owner):
    source = Source(FOUNDER, ENGINEER)
    run_sync(source, deps)
    assert who(owner, "engineer") == {}
    [founder] = who(owner, "founder")
    return source, founder


def test_a_held_person_is_bound_to_one_version_of_one_record(two, deps, owner):
    source, founder = two
    row = held(owner)
    assert row["status"] == "open" and row["candidates"] == [founder] and row["layer_id"] == "public"
    assert row["content_hash"] == RawRecord.new("directory", "engineer", ENGINEER).content_hash
    assert row["identity"] == {"kind": "person", "name": "Sam Okoro", "keys": [["github", "sokoro-dev"]]}
    run_replay(source, deps)
    assert owner.execute("select count(*) as n from held_identity").fetchone()["n"] == 1
    # Undecided, and dismissed, nothing is written.
    settle(deps, row["id"], connector=source)
    owner.execute("update review_item set status = 'dismissed'")
    settle(deps, row["id"], connector=source)
    assert who(owner, "engineer") == {}


@pytest.mark.parametrize("same", [False, True])
def test_a_decision_brings_the_facts_in_once(two, deps, owner, same):
    source, founder = two
    row = held(owner)
    decide(owner, row, founder if same else None)
    stats = settle(deps, row["id"], connector=source)
    assert stats.fetched == 1  # one record, not the source
    settle(deps, row["id"], connector=source)
    run_replay(source, deps)
    mine = founder if same else row["entity_id"]
    assert who(owner, "engineer") == {mine: WHOLE}
    assert held(owner)["status"] == "applied"
    # Nothing is written to the chosen entry itself, so that a split takes it all back.
    direct = owner.execute("select distinct subject from claim where source_ref like 'directory:engineer:%'")
    assert row["entity_id"] in {r["subject"] for r in direct} and founder not in {
        r["subject"] for r in direct
    }
    if same:
        # A later version finds the person by the account that is known now, without asking.
        later = Source(FOUNDER, sam("engineer", "sokoro-dev", "Baker", "worked_at"))
        run_sync(later, deps)
        assert who(owner, "engineer") == {founder: WHOLE}
        owner.execute("update entity set merged_into = null where id = %s", (row["entity_id"],))
        run_replay(source, deps)
        assert who(owner, "engineer") == {row["entity_id"]: WHOLE}


@pytest.mark.parametrize("when", ["before writing", "after writing"])
def test_an_interrupted_run_is_repeated_without_a_trace(two, deps, owner, writer, monkeypatch, when):
    source, founder = two
    row = held(owner)
    decide(owner, row, founder)
    if when == "before writing":
        writer.fail_next = [401]
    else:

        def stopped(_):
            raise WriterError("the worker was stopped")

        monkeypatch.setattr(deps.client, "held_written", stopped)
    with pytest.raises(WriterError):
        settle(deps, row["id"], connector=source)
    assert held(owner)["status"] == "decided" and founder not in who(owner, "engineer")
    monkeypatch.undo()
    settle(deps, row["id"], connector=source)
    assert who(owner, "engineer") == {founder: WHOLE}


def test_two_names_for_one_choice_follow_the_merge(two, deps, owner):
    source, founder = two
    row = held(owner)
    decide(owner, row, founder)
    owner.execute(
        "insert into entity (id, kind, home_layer) values ('rbx:person:real', 'person', 'public/x')"
    )
    owner.execute("update entity set merged_into = 'rbx:person:real' where id = %s", (founder,))
    settle(deps, row["id"], connector=source)
    assert who(owner, "engineer") == {"rbx:person:real": WHOLE}


def test_a_changed_record_is_asked_about_again(two, deps, owner):
    source, founder = two
    row = held(owner)
    decide(owner, row, founder)
    changed = sam("engineer", "sokoro-dev", "Baker", "worked_at")
    run_sync(Source(FOUNDER, changed), deps)
    old = owner.execute("select * from held_identity where id = %s", (row["id"],)).fetchone()
    assert old["status"] == "superseded" and old["note"] == "the record has changed"
    settle(deps, row["id"], connector=source)
    new = held(owner)
    assert new["id"] != row["id"] and new["status"] == "open" and who(owner, "engineer") == {}
    # Even when only the stored file is another one than the index says.
    decide(owner, new, founder)
    owner.execute(
        "update raw_record set content_hash = %s where external_id = 'engineer'", (row["content_hash"],)
    )
    settle(deps, new["id"], connector=source)
    assert held(owner)["status"] == "open" and held(owner)["note"] and who(owner, "engineer") == {}


def test_a_split_or_a_new_candidate_is_asked_about_again(two, deps, owner):
    source, founder = two
    row = held(owner)
    decide(owner, row, founder)
    owner.execute(
        "insert into merge_log (op, from_id, into_id, actor) values ('split', 'rbx:person:x', %s, 'ada')",
        (founder,),
    )
    settle(deps, row["id"], connector=source)
    assert "split" in held(owner)["note"] and who(owner, "engineer") == {}

    # Meanwhile another entry turns out to have the engineer's account.
    decide(owner, row, founder)
    owner.execute("insert into entity (id, kind, home_layer) values ('rbx:person:dev', 'person', 'public/x')")
    owner.execute(
        """insert into claim (layer_id, subject, predicate, value, source_ref)
           values ('public/x', 'rbx:person:dev', 'github', '"sokoro-dev"', 'x')"""
    )
    settle(deps, row["id"], connector=source)
    now = held(owner)
    assert now["status"] == "open" and now["candidates"] == ["rbx:person:dev"]
    assert who(owner, "engineer") == {}
    [item] = owner.execute("select * from review_item where id = %s", (now["review_id"],)).fetchall()
    assert item["status"] == "open" and item["entity_ids"] == ["rbx:person:dev"]
    decide(owner, now, "rbx:person:dev")
    settle(deps, row["id"], connector=source)
    assert who(owner, "engineer") == {"rbx:person:dev": WHOLE}


def test_a_decision_stands_when_its_keys_belong_to_two_people(deps, owner):
    source = Source(LEA, LENA, MIXED)
    run_sync(Source(LEA, LENA), deps)
    run_sync(source, deps)
    [lea], [lena] = who(owner, "lea"), who(owner, "lena")
    row = held(owner, "mixed")
    assert row["candidates"] == sorted([lea, lena])
    decide(owner, row, lena)
    settle(deps, row["id"], connector=source)
    # The next replay would be in doubt again, had nobody decided.
    before = owner.execute("select count(*) as n from review_item").fetchone()["n"]
    run_replay(source, deps)
    assert list(who(owner, "mixed")) == [lena] and list(who(owner, "lea")) == [lea]
    assert owner.execute("select count(*) as n from review_item").fetchone()["n"] == before


def test_what_waits_in_a_private_layer_stays_there(deps, owner, db):
    owner.execute("insert into layer (id, scope, source) values ('firm/mail', 'firm', 'mail')")
    source = Source(FOUNDER, ENGINEER)
    source.layer = "firm/mail"
    run_sync(source, deps)
    row = held(owner)
    assert row["layer_id"] == "firm/mail" and row["entity_id"].startswith("local:person:t-")
    with db.view() as conn:
        for table in ("held_identity", "review_item"):
            assert conn.execute(f"select count(*) as n from {table}").fetchone()["n"] == 0
    decide(owner, row, row["candidates"][0])
    settle(deps, row["id"], connector=source)
    assert who(owner, "engineer") == {}
