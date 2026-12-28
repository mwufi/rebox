# Rebox v0 — Contracts

These are the interfaces between services. Every slice builds against this file. If a slice needs to change a contract, it stops and reports back instead of changing it unilaterally.

## 1. Concepts (the whole data model)

| Concept | What it is | Table |
| --- | --- | --- |
| Entity | a thing: person, company, launch, event, place | `entity` |
| Claim | one fact about an entity, in one layer: subject + predicate + (object entity **or** value) | `claim` |
| Layer | who can see a set of claims, and where they came from | `layer` |
| Predicate | the vocabulary: which kinds of facts exist | `predicate` |

- A predicate with `object_kind` set is an **edge** type; claims using it must have `object_id`. With `object_kind` null it is an **attribute** type; claims must have `value` and no `object_id`.
- Attribute `value` is a JSON scalar (or array) — except predicates with `meta.value_type = "json"` (e.g. `milestone`), whose value is a JSON object. Edge `value` is an object of edge props, or null.
- Every entity has a `name` claim (predicate `name`, value a JSON string). Search uses it.
- `cardinality = 'one'`: the fold keeps one winner per subject+predicate. `'many'`: keeps every distinct object/value. For links, an optional `value.episode` distinguishes separate periods with the same object (§25).

Schema: `db/migrations/0001_core.sql` (+ `0004_rls_indexes.sql`, see §2a). Operational tables (change feed, jobs, connector state, raw index, resolution log, review queue, merge log): `db/migrations/0002_ops.sql`. Vocabulary: the starter templates in `db/templates/` (§50); a development database starts with the people one, `db/seed/0001_vocabulary.sql`.

## 2. Layers and access

- Layer ids: `public/<source>` (e.g. `public/wikidata`), `firm/<source>` (the Team space, §17), `team/<team>/<source>` (reserved, unused), `user/<user>/<source>`.
- Precedence for the fold (narrowest wins): `user` > `team` > `firm` > `public`; ties within a scope break by worker trust, newest `updated_at`, directness and claim ID.
- **Who can hide a fact.** A claim with `retract` from a bot replaces that bot's own statement (same `source_ref`, §5) and takes no other part in the fold: what other sources say stands. One from a person (`people-external-000000`, or no worker in a private layer) competes like any claim, and hides the fact for whoever sees it while it wins. `standing` in `apps/api/src/fold.ts` is the rule; every query that picks a winner applies it.
- **Database access always goes through role `rebox_app`** (RLS applies; superusers bypass it). Owner/superuser URLs are only for migrations and test setup.
- **Every transaction must first call** `select rebox_set_view(visible text[], writable text[])`. With nothing set, a session sees and writes nothing.
- v0 viewers:
  - anonymous: visible = all `public/*` layers; writable = none.
  - ingest token (worker): visible = all `public/*`; writable = the one layer named in the request.
  - admin token, and a steward deciding on merges: visible = all `public/*`; writable = all `public/*` (merge/split only).
  - account token (`rbxu_...`, §16): visible = all `public/*` plus the account's `user/<id>/*` layers, and all `firm/*` layers for an editor and up; writable = the one `user/<id>/<source>` or `firm/<source>` layer named in the request.
  - external worker token: reads also see the `firm/*` layers the worker may write.
  - A private graph (`REBOX_ACCESS=private`, or the owner's setting, §17): an anonymous caller reads nothing except `/health`, `/v0/server` and the way in (`/v0/auth/*`, `/v0/setup`, §18) (401). Any valid token reads as above.
  - `REBOX_ENV=dev` only: header `X-Rebox-Viewer: <user id>` adds `user/<id>/*` and their teams' layers (for testing private layers).
- Compute "all public layers" as `select id from layer where scope = 'public'`.

### 2a. Querying under RLS (indexes)

Under RLS, Postgres uses an index only when the operator is leakproof. `value #>> '{}'` and pg_trgm `%` are not. Therefore:
- **Compare attribute values with `claim.value_text`** (a stored generated column = `value #>> '{}'`), never with `value #>> '{}'` or `value->>...`. Index: `(predicate, value_text) where object_id is null`. Use it for hard-key lookups and `attr eq` filters.
- **Never read all of an entity's edges.** An account can have millions of followers. `claim_out_idx (subject, predicate, object_id)` and `claim_in_idx (object_id, predicate, subject)` deliver edges in order, so page through them (`foldEdgePage`, `foldEdgeGroups`) and name the predicates you want (`foldFacts` with `predicates` or `except`), so the others are not read.
- To find every edge of a predicate, whoever has it, write `predicate collate "C" = $1`: only that form uses `claim_edge_predicate_idx`.
- In a policy, write `(select rebox_visible())` and `(select rebox_writable())`, which Postgres evaluates once, not the bare call, which it evaluates per row. A bare call also lets it guess how many rows the layer has: for a layer that is not in the statistics it guesses one, and reads the whole layer where it should look up a row. For the same reason, look rows up by key with the layer as a joined column, not `layer_id = $1`, when there are many keys (`claimStates`).
- A condition with `coalesce(...)` in it is not leakproof either. Work the id out first, in a lateral of its own, and then look the row up by it.
- **A large sorted set is read from an index in order** (`query-set.ts`, migration 0019): names through `search_name_order_idx`, numbers through `claim_number_idx`. Lookups in such a query are `cross join lateral (... offset 0)`, which Postgres cannot turn into a join that loses the order.
- **Working tables** (`raw_record`, `frontier`, `resolution_log`, `review_item`) have row security by `layer_id`: `'public'` for rows made from public layers alone, else the private layer they were made for, read and written only by a view that sees it. The default is `rebox_work_layer()`: `'public'`, or the one private layer the session sees; a session that sees several must name one. `change` rows are read by views that see their layer (merges and splits, which name no layer, by all) and are only ever inserted. `rebox_metrics` reads the `'public'` rows and the changes of public layers. A connector for a private layer opens its views with that layer (`Db.view(also=...)`) and keeps its raw files under `private/<layer>/`.
- **Name search uses `search_name`** (entity_id, layer_id, name; no RLS because it only holds names from `public/*` layers, maintained by trigger; indexed by `lower(name)` and by trigram), unioned with an RLS-filtered scan of `claim where predicate = 'name' and layer_id not like 'public/%'` for the viewer's private names. `/v0/search` reads at most 500 public names per way of matching: names that begin with the query (in order, so an exact match is always found), a later word that begins with it, names that contain it, similar words. Only if nothing matched does it compare whole names, which forgives a typo in every word or another word order. Queries of one or two letters match the start of a word only. Exclude merged entities via `entity.merged_into is null`.

## 3. Entity ids (deterministic minting)

- Format: `rbx:<kind>:<id>` where `<id>` matches `[a-z0-9-]+`. Entities first written in a private layer use `local:<kind>:<prefix><id>`.
- **Private ids.** A private layer mints only `local:` ids that carry its prefix: `t-` for `firm/*`, `u` + the first 10 hex of sha256(owner) + `-` for `user/<owner>/*`, `g` + the same for `team/<owner>/*`. The writer refuses anything else, for bots too (a bot may still name an entity that already exists and that it can see). So a private layer never takes an id a public source would mint, and no refusal tells anyone what a private layer tracks. If an older private layer did mint an `rbx:` id, the first public write that mints it takes the entity over (`rebox_publish_entities`): its home becomes the public layer, and the private claims stay private.
- Ids are minted by the **worker resolver** and are deterministic, so retries never create duplicates:
  - `id = base32_lower_nopad(sha256(f"{kind}|{key}|{normalized_value}"))[:20]`, using the entity's strongest identity key in this order: `wikidata`, `open_library`, `isbn`, `cosign_id`, `domain`, `github`, `x_id`, `x_handle`, `linkedin`, `hn_user`, `hn_story`, `url`, `website`, `email`, then — for minting only — `name`. (`x_id` comes before `x_handle` because a handle can pass to somebody else. Entities minted before that change keep their ids; they are found by their keys.) Keys that do not count (§4) or that pass 1 set aside (§8) are never minted from.
  - `name` applies only to a `company` with no identity key whose folded name is not a placeholder ("stealth", "self-employed", …) and has ≥ 2 tokens or ≥ 6 characters; value = the folded name. `name` is never an identity key.
  - Any other entity with no key: `sha256(f"{kind}|src|{source}|{record}#{kind}:{normalize_name(name)}")`, where `record` is the raw record's external_id.
  - Folded name: NFKC, casefold, strip accents, trim, collapse whitespace; companies also drop one trailing `(...)`, trailing punctuation except closing brackets, a leading `the `, and trailing legal suffixes (`inc, llc, l.l.c., ltd, corp, corporation, co, gmbh, s.a., sa, plc, pbc`) repeatedly, never down to nothing. Reference: `apps/worker/rebox_worker/names.py`.
- Seeded fixed ids are allowed for well-known entities, e.g. `rbx:place:san-francisco`.

## 4. Normalizers (identity values are stored normalized)

| name | rule | example |
| --- | --- | --- |
| `qid` | uppercase, must match `Q\d+` | `q42` → `Q42` |
| `handle` | lowercase, strip leading `@`, strip URL prefix | `https://x.com/Jack` → `jack` |
| `domain` | lowercase host, strip scheme, port, path, and leading `www.` labels while the rest still contains a dot (repeatedly, so the result is a fixed point) | `https://www.Stripe.com/about` → `stripe.com` |
| `url` | lowercase scheme+host, drop leading `www.` labels the same way, drop trailing `/`, drop query/fragment | `https://www.acme.ai/` → `https://acme.ai`; `http://www.com` → `http://www.com` |
| `email` | lowercase, trim | |
| `linkedin` | `https://linkedin.com/{in,company,school,showcase}/<slug>`: drop subdomain, query and sub-pages, decode percent-encoding, lowercase; `/pub/` and `/sales/` addresses are errors | `https://uk.linkedin.com/in/Dana-Li?trk=x` → `https://linkedin.com/in/dana-li` |
| `exact` | trim only | |

Both services must agree exactly: shared cases live in `contracts/normalize-cases.json`, and both test suites run them. Edge cases the table leaves open (unicode hosts lowercased not punycoded, url ports kept without leading zeros, userinfo dropped, scheme-less urls get `https`, `domain` needs a dot) are pinned in that file.

**Values that do not count.** Some values are true but identify nobody, and matching on one joins strangers. They are stored like any other claim and never used to match or to mint: a person's `website` or `url` (often their employer's), the bare address of a site where everybody has a page (`linktr.ee`, `github.com`) unless the company is named like it, and shared mailboxes (`info@`, `sales@`). The lists are in `apps/worker/rebox_worker/keys.py` and `apps/api/src/keys.ts`; `contracts/shared-keys.json` holds the shared cases.

Name matching (resolver fuzzy pass): lowercase, strip punctuation and accents, collapse whitespace.

## 5. Claims writer API (the only write path)

`POST /internal/claims` — `Authorization: Bearer $INGEST_TOKEN`

```json
{
  "layer": "public/wikidata",
  "claims": [
    { "subject": {"mint": {"id": "rbx:company:abc", "kind": "company"}},
      "predicate": "name", "value": "Stripe", "source_ref": "wikidata:Q7624104" },
    { "subject": {"id": "rbx:person:def"}, "predicate": "worked_at",
      "object": {"id": "rbx:company:abc"}, "value": {"title": "CTO"},
      "valid_from": "2012-01-01", "source_ref": "wikidata:Q7624104:P112:Q123" }
  ]
}
```

- `subject` / `object` is `{"id": ...}` (must already exist and be visible) or `{"mint": {"id", "kind"}}` (created if missing, `home_layer` = request layer; if it exists already it is reused).
- If `layer` matches `public/<source>` and does not exist, the writer creates it (`scope='public', source=<source>`).
- Optional per claim: `valid_from`, `valid_to` (ISO dates/timestamps), `retract` (bool).
- Validation per claim: predicate exists; edge/attribute shape matches; subject kind ∈ `subject_kinds`; object kind = `object_kind`; predicates with `meta.private = true` are rejected in `public/*` layers; identity predicates have normalized values.
- Semantics: one transaction for the whole batch (max 1000 claims). Upsert on `(layer, source_ref, subject, predicate, object, episode)`. The last write to the same key wins. Empty episode covers attributes and the original link.
- Response `200`: `{"written": n, "minted": m}`. Response `400`: `{"error": "validation", "details": [{"index": i, "message": "..."}]}` and nothing is written. `index` is the claim's position in the request, also for claims the database refuses (a failed batch is re-checked claim by claim; for a duplicated key, the last occurrence). `index: -1` only for request-level problems: body, worker, layer, run, permissions, or a database error no single claim causes. Clients drop the named claims and resend the rest.

## 6. Read API v0 (public, anonymous)

All responses are JSON. Entity references in responses are `{"id","kind","name"}` ("EntityRef").

| Method + path | Returns |
| --- | --- |
| `GET /health` | `{"ok": true, "db": true}` |
| `GET /v0/stats` | `{"entities": {kind: n}, "claims": n, "layers": [{id, claims}], "last_seq": n}`. Every number counts only what the caller can see; `last_seq` is the newest change they can see, so it does not move when someone else writes privately |
| `GET /v0/predicates` | `[{id, subject_kinds, object_kind, cardinality, meta}]` |
| `GET /v0/search?q=&kind=&limit=20` | `[{"id","kind","name","score"}]` (pg_trgm on `name`, merged entities excluded) |
| `GET /v0/entities/:id` | Entity view (below). If merged, `301`-style JSON: `{"redirect": "<into id>"}` with status 200 and the target's view under `"entity"` |
| `GET /v0/entities?ids=a,b` | `[EntityRef]` |
| `GET /v0/entities/:id/edges?predicate=&dir=out\|in&limit=50&cursor=` | `{"edges": [Fact], "next": cursor\|null}` |
| `POST /v0/query` | Query (below) |
| `POST /v0/graph` | Explore links and monitor events (§25) |
| `POST /v0/resolve` | Resolve visible identity keys or suggest candidates |
| `POST /v0/evidence` | Inspect sources of a visible fact: `{sources: [{fact, verdict, trust, difference, checked_at, superseded, refresh}], next}`. [GRAPH.md](GRAPH.md) explains the words |
| `POST /v0/shared-list` | Read a reviewed list snapshot with its secret link (§25) |
| `GET /v0/live?after=` | The same as it happens, as server-sent events (§26) |
| `GET /v0/copy?after=&limit=`, `POST /v0/copy {"ids"}` | The public graph for a server that keeps a copy (PROTOCOL.md, "Copy") |
| `GET /v0/changes?after=0&limit=500` | `{"changes": [{seq, op, layer_id, subject, predicate, object_id, at}], "next": seq}` |

Entity view:
```json
{ "id": "rbx:person:abc", "kind": "person", "name": "Maya Chen", "merged_from": ["rbx:person:old"],
  "facts":    [Fact],   // outgoing: this entity is the subject (after the fold)
  "incoming": [Fact],   // edges where this entity is the object
  "facts_counts":    {"worked_at": 3},      // total folded edges per edge predicate (outgoing)
  "incoming_counts": {"based_in": 2277},   // same, incoming
  "counts_capped": [] }                     // predicates whose total stopped at 10,000: there are more
```
`facts`/`incoming` hold every attribute plus at most 12 edges per edge predicate, ordered by predicate, the other entity's id and episode; `GET /v0/entities/:id/edges` uses the same order, so a client continues where the view stops. An edge whose other side was merged is listed at the first of the ids it was written with, and shows the un-merged entity.
Fact:
```json
{ "predicate": "worked_at", "value": {"title": "CTO"}, "object": EntityRef | null,
  "subject": EntityRef, "valid_from": "...", "valid_to": null,
  "layer": "public/wikidata", "source": "wikidata", "source_ref": "...",
  "observed_at": "...", "recorded_at": "...", "updated_at": "..." }
```

Query (AND of filters; v0):
```json
{ "find": "person",
  "where": [
    { "name": "chen" },
    { "edge": { "predicate": "worked_at", "dir": "out", "to": "rbx:company:abc",
                "during": { "from": "2018-01-01", "to": "2021-12-31" } } },
    { "edge": { "predicate": "founded", "dir": "out" } },
    { "attr": { "predicate": "yc_batch", "eq": "W24" } }
  ],
  "limit": 50, "cursor": null }
```
→ `{"results": [{ "id", "kind", "name", "reasons": ["worked_at Stripe 2019–2021"] }], "next": cursor|null}`
- `edge.to` optional (any object); `dir: "in"` matches edges pointing at the result entity; `during` requires a known date overlapping the range. `started`, `ended`, `past`, `property` and `start_year` constrain the same link. `explain: true` adds matching facts to each row (§25).
- `attr` supports `eq`, `gte`, `lte`, `contains` (text, case-insensitive).
- `crm` filters by what a private space keeps: pipeline, owner, custom fields (§21).
- Result rows are EntityRefs, so they carry `avatar` when there is one.

Columns and sorting (all optional), so one request fills a page of a table:
```json
{ "find": "company", "where": [],
  "columns": [{ "predicate": "headcount" }, { "predicate": "worked_at", "dir": "in" }],
  "sort": { "predicate": "headcount", "order": "desc" }, "count": true }
```
→ each row gains `"cells": { "headcount": {"items": [{"value": 120, "source": "yc"}]}, "in:worked_at": {"items": [{"entity": EntityRef, "value": {"title": "CEO"}, "from", "to", "source"}], "n": 40} }`, and the response `"count": 3271`
- `columns`: at most 20. A column's key is the predicate, prefixed `in:` for `dir: "in"`. Cells hold folded values; empty cells are left out. An item in a private layer also carries `layer`, so a table can show what not everyone sees. An edge cell carries at most 3 items, current first, and `n` when there are more.
- `sort`: by an attribute (numbers as numbers, text without case) or, for an edge predicate, by how many edges each entity has. Entities without a value come last in both orders. The default order is by id. A cursor belongs to the sort it came from. In a kind with more than 100,000 entries, only a sort by name or by a number works without a filter; any other needs filters that leave few enough to sort, and is refused otherwise (400, with a message to show).
- `count`: how many entities match, counted up to 10,000.
- `group`: `{"predicate", "dir?", "by?", "tz?"}` counts what matches instead of listing it. The response gains `"groups": [{"value" | "entity" | "from", "n"}], "group_count", "ungrouped"`, and `results` is empty. Groups by value or linked entry come largest first; with `by` (`day`, `week`, `month` or `year`, of a date field or of when a link began) they are the latest periods that have any, oldest first, and `from` is the day each starts in the time zone `tz`. An entity counts once in each group it is in, and in `ungrouped` when it is in none. `limit` is how many groups. It goes with neither `columns`, `sort` nor `cursor`.

The server stops a database statement after 30 seconds, here and in every other route, and answers 503 `{"error": "timeout", "message"}`. Nothing of the request is saved.

## 7. Admin API v0

`Authorization: Bearer $ADMIN_TOKEN`, or the token of an account with the role steward or owner (§17). Decisions are logged under the account's id, or `admin` for the shared token.

| Method + path | Effect |
| --- | --- |
| `GET /v0/review?status=open` | `[review_item + candidate EntityRefs]`, each with `held`: the people of source records that wait for it (§8, "Held people") |
| `POST /v0/admin/held/:id {"entity"}` | says who a held person is: the id of a candidate, or null for somebody new. The worker then adds that one record's facts. The same answer twice changes nothing; another one, once the first is being applied, is a 409 |
| `POST /v0/admin/merge {"from","into","review_id?"}` | sets `entity.merged_into`, logs `merge_log`, resolves the review item and any open duplicate report of the same two, emits `change` op `merge` |
| `POST /v0/admin/split {"id"}` | clears `merged_into`, logs, emits `split` |
| `POST /v0/admin/review/:id/dismiss` | marks dismissed. Matches nobody: people held for it stay unwritten, and are asked about again when their source is replayed |
| `POST /v0/admin/predicates {"predicates": [{id, subject_kinds, object_kind, cardinality, meta}]}` | adds or replaces up to 200 predicates → `{"created", "updated"}`. A kind exists once a predicate names it. An attribute cannot become an edge or the reverse (409). `meta.options` lists the values a text attribute can have; a person's edit with another value is refused, a bot's claim is not. `meta.inverse` is a link's label on the entry it points at ("Cited by"). `meta.format` says how a value reads: `percent` (12.5 is 12.5%), `rating` (1 to 5) and `currency` (with `meta.currency`, such as `USD`) on an `int` or `number`, `email` and `phone` on a `text`. A person may write "$1.2M" or "12.5%"; a value that does not fit is refused, a bot's claim is not. The card lists the formats a server knows under `field_formats`. `meta.timeline` puts its dated facts on an entry's timeline. `meta.hidden` keeps a predicate and its facts, and tells explorers to stop showing and offering it |
| `POST /v0/admin/kinds {id, one, many, hidden}` | names a kind ("Board game", "Board games"), or hides it from explorers. A kind the graph does not have yet is made: it gets `name`, `description`, `website`, `avatar` and `related_to`, where the graph has them. 201 when made. The card lists the names under `kind_names` |

Reads follow `merged_into` chains: facts of merged-away entities appear on the target; search and query return only un-merged entities.

**Merge map** (migration 0011). `entity_merge(member, root)` stores, for every merged-away entity, the un-merged entity its chain ends at. Triggers on `entity` keep it in step in the same transaction, whoever sets `merged_into`; nothing else writes it.
- Any read that needs a canonical id does `left join entity_merge m on m.member = x.id` and takes `coalesce(m.root, x.id)`; a root's group is `where m.root = <root>` plus the root itself. Never walk `merged_into` over the whole graph.
- A viewer sees a row only when both ends are visible, so a private entity merged into a public one is invisible to everybody else.
- A merge that would make a cycle, or whose target the session cannot see, is refused. Merges wait for each other until commit, so keep transactions that set `merged_into` short.

## 8. Worker contracts

**RawRecord** (JSON file in the raw store):
```json
{ "source": "hn", "external_id": "story:41234567", "url": "https://...",
  "fetched_at": "2026-11-01T00:00:00Z", "content_hash": "sha256:...", "payload": { ... } }
```
- Store key: `{source}/{yyyy}/{mm}/{dd}/{sha256(external_id)[:16]}.json`. Indexed in table `raw_record`; unchanged `content_hash` is skipped on re-fetch.
- `RAW_STORE` = `file:///abs/path` or `s3://bucket/prefix`.

**Connector** (Python, `apps/worker/rebox_worker/connectors/<name>.py`):
```python
class Connector(Protocol):
    name: str                      # 'hn'
    layer: str                     # 'public/hn'
    interval_s: int                # schedule
    def fetch(self, ctx: Ctx, cursor: dict | None) -> Iterator[RawRecord | CursorUpdate]: ...
    def extract(self, rec: RawRecord) -> list[ClaimInput]: ...   # pure; no network, no DB
```

**ClaimInput / EntityRef** (before resolution):
```python
EntityRef = {"id": str} | {"kind": str, "identity": {predicate: raw_value}, "name": str | None,
                           "context": [EntityRef] | None}   # context = related entities for scoped fuzzy match
ClaimInput = {"subject": EntityRef, "predicate": str, "object": EntityRef | None,
              "value": Any, "valid_from": str | None, "valid_to": str | None, "source_ref": str}
```
Extractors emit identity facts as ordinary claims too (e.g. a `wikidata` claim), so identities are queryable.

**Resolver** (worker, reads DB as `rebox_app` with all public layers visible): for each unresolved EntityRef, in order:
1. **hard keys**: normalized identity value matches an existing identity claim → that entity (following `merged_into`). Several distinct entities open an `ambiguous_match` review. People and authors wait for review before claims are written. Other kinds keep the oldest candidate while pending. Set aside, with the reason in the log row's evidence: a value more than 5 entities carry, a different `wikidata` or `open_library` ID, and a conflicting `x_id` for a person or an `x_handle` match. If one handle belongs to several X accounts, a mention of the bare handle means the account seen with it last. A person or author who shares only an `email` with an entity, and has another `github`, `linkedin`, `x_handle` or `hn_user` than it, waits for review too, also when it is the only match: people share addresses. An account in common settles it. `POST /v0/resolve` and everything added by hand follow the same rule.
2. **scoped fuzzy**: if `context` entities resolved, a same-kind entity with equal normalized name that has any edge to a context entity → match (confidence 0.8). A person with another account of one of those four kinds waits for review: a namesake and colleague, or a second account.
3. **company name** (`company` refs with no identity key; never persons): un-merged companies with a visible public `name` that folds equal (candidates via `search_name`). A keyed candidate is a target only if *safe*: a `wikidata` claim, or a `domain` whose registrable label equals the folded name without spaces/punctuation, or ≥ 5 distinct subjects with non-`follows` edges to it. One keyed and safe → match (0.7). Several keyed with a safe one → the oldest safe one, plus a `possible_duplicate` review item (once per entity set). Else, if the name converges (§3) → the name-only company with the most claims, tie oldest (0.6).
4. **mint**: deterministic id (section 3).
Every decision writes `resolution_log`. Batch-local cache so one batch resolves consistently.

**Held people** (migration 0170). A person or author held for review is a row in `held_identity`, bound to source, record id, content hash and which of the record's people it is. It is as private as the layer it was made for.
- A steward answers with `POST /v0/admin/held/:id`, which queues a job `held` (`{"source", "held"}`). The worker extracts that one stored record again and sends it through the normal resolver and claims writer, with the person on **an entry of their own**. Then `POST /internal/held/:id/written` (ingest token) merges that entry into the chosen one, or keeps it apart, under the reviewer's name. No claim of the record is written to the chosen entry, so `POST /v0/admin/split` with the person's own entry undoes the decision.
- The answer counts for that version of the record only, also in later replays. A new version is resolved from the start; if it is matched to the same entry, its facts stay on the person's own entry.
- Asked again, with the reason in `note` and nothing written: the record changed, it points at somebody the reviewer did not see, or the chosen entry was split or is gone. A choice that was merged into another entry since follows the merge.
- Merging all candidates of a review item with its `review_id` also answers for the people held for it.
- "Somebody new" is noted as a dismissed `possible_duplicate`, so the duplicate check leaves the two apart.
- People held in a private layer wait there. Stewards do not see that layer, so nobody can settle them through the API yet.

**Jobs**: table `job`, claimed with `FOR UPDATE SKIP LOCKED`; kinds `sync` (`{"source"}`), `held` (above) and `replay` (`{"source"}`: re-extract from raw store, no fetch). `connector_state` holds cursor and schedule.

**Rechecks** (migrations 0092 and 0150). `raw_record.checked_at` is the last time a source confirmed the stored version, `attempted_at` reserves a record for a day, and `failed_at` with `failure` (`missing`, `limited`, `unavailable`) says that an attempt failed. A connector that reads each record again has `recheck_days(ctx) -> int`. The scheduler keeps the answer in `connector_state.recheck_days`: 0 is off, null is a source that promises nothing per record. `freshness.Rechecks` reserves and settles a batch; its run counts are `recheck_due`, `recheck_attempted`, `recheck_checked`, `recheck_missing`, `recheck_limited`, `recheck_unavailable` and `recheck_deferred`.

**Withdrawals** (migration 0190). A connector with `withdraws = True` takes back what its source no longer says. Each of its `source_ref`s begins with the record's own id, so that two records never share a claim.
- After each full sync the pipeline looks for the connector's claims whose record (`claim_origin`) has a newer version or is gone, and retracts those that `extract` does not make of the record now. It reads this from the tables, so a sync that broke off leaves nothing behind. A sync with `--limit` withdraws nothing.
- `fetch` yields `Gone(external_id)` for a record that the source no longer has. The connector decides when that is certain. `raw_record.gone_at` keeps a replay from reading it again; a new version of the record clears it.
- An entry about which others still say something keeps its last name, as with `replay --retract-stale`.
- **It stops when too much would go:** more than 50 facts and more than 5% of what the source says. Then nothing is withdrawn, the sync fails with `WithdrawalsRefused`, and so does the next one, until someone has looked and runs `rebox-worker sync <source> --withdraw-all`.
- The stored files of a record that is gone stay in the raw store.

## 9. Environment variables

| Var | Used by | Example |
| --- | --- | --- |
| `DATABASE_URL` | api, worker | `postgres://rebox_app:rebox_app@localhost:54329/rebox` (app role) |
| `MIGRATE_DATABASE_URL` | migrate | owner URL (password may come from `PGPASSWORD`) |
| `APP_DB_PASSWORD` | migrate | password set on role `rebox_app` |
| `PORT` | api | `3000` |
| `INGEST_TOKEN` | api, worker | secret |
| `ADMIN_TOKEN` | api; worker (optional: applies table trust, runs dedupe merges) | secret |
| `API_URL` | worker | `http://localhost:3000` |
| `RAW_STORE` | worker | `file:///abs/.data/raw` or `s3://bucket/raw` |
| `REBOX_ENV` | api, worker | `dev` \| `prod` |
| `REBOX_NAME` | api | `Rebox` (the name on the server card, §15) |
| `REBOX_DESCRIPTION` | api | one line saying what this graph holds (optional) |
| `REBOX_ACCESS` | api | `public` (default) \| `private` (every read needs a token, §2) |
| `REBOX_ORIGINS` | api | comma-separated addresses this server answers at, e.g. `https://graph.example.org` (default `http://localhost:<PORT>`); needed for explorers to pin it (§15) |
| `REBOX_MOVED_TO` | api | set at an address the server has left: the address it lives at now, shown as `moved_to` on the card so explorers follow it (§15) |
| `REBOX_SETUP_TOKEN` | api | 32 or more characters; makes the first owner (§18) |
| `REBOX_SESSION_DAYS` | api | `30` (how long a browser stays signed in, §18) |
| `REBOX_IDLE_MINUTES` | api | `0` (never; ends a session nobody used for this long, §18) |
| `REBOX_LOG_DAYS` | api | `400` (how long the security log keeps an event, §53) |
| `REBOX_ALERT_URL`, `REBOX_BACKUP_MAX_AGE_HOURS` | api | unset (§51) |
| `REBOX_TRUST_PROXY`, `REBOX_RATE_LIMITS` | api | `false`, on in production (§52) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `X_CLIENT_ID`, `X_CLIENT_SECRET`, `COSIGN_CLIENT_ID` | api (optional) | offer sign-in with that provider (§18, docs/SIGN_IN.md) |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_NAME`, `OIDC_TRUST_EMAIL` | api (optional) | offer sign-in with the graph's own OpenID Connect provider (§18) |
| `USER_AGENT` | worker | `rebox-bot/0.1 (+https://rebox.example)` |
| `GITHUB_TOKEN` | worker (optional) | enables live GitHub connector |
| `X_BEARER_TOKEN` | worker (optional) | enables live X connectors |
| `ANTHROPIC_API_KEY` | worker (parsers), api (wiki) | enables AI parsing and wikis |
| `EXA_API_KEY` | worker (optional) | enables Exa discovery |
| `COSIGN_URL` | worker (optional) | a server with Cosign's shape to read; cosign.co is refused (SOURCES.md). The compose file does not pass it on |
| `PARSER_MODEL` | worker | `claude-haiku-5-5` |
| `WIKI_MODEL` | api | `claude-haiku-5-5` |
| `WIKI_PUBLIC` | api | `false` (true lets anonymous viewers generate wikis) |
| `X_MAX_USER_READS_PER_RUN` / `X_MAX_POST_READS_PER_RUN` | worker | `2000` / `1000` |
| `EXA_MAX_REQUESTS_PER_RUN` | worker | `100` |
| `PARSER_MAX_CALLS_PER_RUN` | worker | `2000` |
| `METRICS_DB_PASSWORD` | migrate, grafana | password for role `rebox_metrics` |
| `AWS_REGION` | worker (s3 raw store) | `us-west-2` |
| `SCHEDULE_INTERVAL_S` | compose scheduler | `900` |

## 10. Repository conventions

- Monorepo: `apps/api` (TypeScript, Node 22, Hono, `postgres` driver, vitest), `apps/web` (React + Vite, built into `apps/api/public`), `apps/worker` (Python 3.13, uv, psycopg 3, httpx, pytest), `db/`, `infra/`, `fixtures/raw/`, `docs/`.
- Tests use a real Postgres: `scripts/test-db.sh <dbname>` prints the owner URL then the app URL. Shared dev server: `postgres://postgres@localhost:54329/postgres`. Each slice uses its own database names prefixed with its slice id.
- No service imports another service's code. They share only these contracts and the database schema.

## 11. Packaging (from S3)

- `apps/api`: `pnpm --filter @rebox/api build` must emit `dist/server.js`; the image runs `node dist/server.js` from `/app/apps/api` and serves static files from `apps/api/public` (resolve it relative to `dist/..`).
- `apps/worker`: console script `rebox-worker` must support `--help`; the image runs from `/app` with fixtures at `/app/fixtures/raw/<source>` (resolve fixtures relative to the repo root, overridable by `FIXTURES_DIR`).
- Commit `pnpm-lock.yaml` and `apps/worker/uv.lock`; images use frozen/locked installs when present.

## 12. Provenance: workers, runs, evidence (migration 0005)

Every write comes from a **worker** (a named, accountable writer) inside a **run**. Internal spiders and external contributors are the same thing with different trust.

- **Worker id:** `<name>-<kind>-<6 digits>`, e.g. `dbooth-spider-292929`, `hn-connector-104233`, `xbio-parser-551021`. Kinds: `connector`, `spider`, `parser`, `enricher`, `external`. A worker's identity is stable across runs; `worker.config` holds what makes it distinct (e.g. its seed list).
- **Default trust** (0–1): connector 0.8, spider 0.8, parser 0.6, enricher 0.5, external 0.3. The source trust table `config/trust.yaml` overrides by source (wikidata 0.9, github 0.8, hn 0.7, x_spider 0.75, exa 0.7). The pipeline applies it on registration while a worker's trust is still its kind default or the value the table last set (`config.trust_source='table'`); this needs `ADMIN_TOKEN` in the worker's env. Admin-set trust is never overridden.
- **Legacy claims:** claims written before 0005 belong to `<source>-connector-000000` (migration 0008); the 0.5 trust for claims with no worker is only a fallback.
- `PATCH /v0/admin/workers/:id` also accepts `config` (object, merged shallowly). The pipeline's table-trust PATCH sends `{trust, config: {trust_source: 'table', trust_table}}`. An import registers a bundle worker that is new on the target with the target's table trust and marker; existing workers keep their trust.
- **`replay <source> --retract-stale`** (CLI only): retracts, as the writing worker, the live claims of the source's workers in its layers whose `source_ref` the replay did not emit — excluding claims written in import runs, resolver-added `<source>:entity:<id>:name` claims, and an entity's last live name while it has other facts. Refuses above 30% of the source's claims in a layer, or on extract errors, unless `--force`.
- **Registration** (ingest token): `POST /internal/workers {name, kind, source, layers, config?, description?, id?}` → `{id}`; idempotent on `(name, kind, source)` when `id` is omitted (returns the existing worker). External workers: `POST /v0/admin/workers` (admin token) → `{id, token}`, token shown once, format `rbxw_<worker id>_<32 hex>`, stored as sha256 in `worker.token_hash`. `POST /v0/admin/workers/:id/token` → `{token}` gives it a new one, and the old one stops working at once.
- **Runs:** `POST /internal/runs {worker, kind}` → `{run_id}`; `PATCH /internal/runs/:id {status?, stats?, error?}` (stats merge). The worker pipeline opens a run per sync/replay/parse and closes it with final stats (`fetched, claims, written, minted, matched, review, rejected, api_calls, cost_usd`).
- **Writer (§5) additions:** request body gains `"worker": "<id>"` (required) and `"run_id"` (optional); each claim may carry `"evidence": [{"url", "author"?, "quote"?, "observed_at"?}]`. Validation: worker exists and is `active`; `layer` ∈ `worker.layers` (a `public/<source>` layer is still auto-created); evidence is **required** when the worker kind is `parser`, `enricher` or `external`. The ingest token may act as any internal worker (`owner = 'rebox'`); an external token acts only as its own worker. `last_seen_at` is updated on every write.
- **Worker models:** `ClaimInput` gains `evidence: list[{url, author?, quote?, observed_at?}] | None`; the resolver copies it onto the `ClaimWrite` it sends.
- **Fold tie-break within a scope:** higher `worker.trust` first, then newest `updated_at`.
- **Fact view (§6) additions:** `worker` (id), `evidence` (array or null), and `support` = number of distinct (layer, source_ref) rows across the viewer's visible layers that back the same fact key (corroboration).
- **Predicates:** `object_kind = '*'` means any entity kind (used by `follows`). New in the seed: `x_id` (identity), `avatar`, `milestone` (attribute, many, value `{title, kind, url}`, dated by `valid_from`), `follows` (→ `*`), `acquired` (company → company). `meta.timeline = true` marks predicates that belong on timelines.

## 13. Discovery frontier (migration 0005)

Spiders record what they have discovered but not yet indexed in `frontier (source, key, kind, label, score, depth, discovered_by, status, payload)`. It is operational state, not graph facts. `score` ranks what to index next (e.g. how many seed accounts follow an X account). Spiders must respect per-run budgets (env, §9).

## 14. Read API additions

| Method + path | Returns |
| --- | --- |
| `GET /v0/workers` | `[{id, kind, source, owner, trust, status, last_seen_at, claims_total, claims_24h, runs_ok, runs_failed, last_run}]` |
| `GET /v0/workers/:id` | worker + recent runs + `throughput` (claims per hour, last 48 h) + claims by predicate + 20 recent facts |
| `GET /v0/stats/timeseries?metric=entities\|claims&by=kind\|worker\|layer&bucket=hour\|day&since=` | `{"buckets": [{"t", "key", "n"}]}` (entities = first claim per subject; kind from the id prefix). Buckets are UTC |
| `GET /v0/entities/:id/timeline` | `{"events": [{"at", "kind", "title", "predicate", "other": EntityRef\|null, "fact": Fact}]}` newest first: dated facts (`valid_from`/`valid_to` of edges and `milestone`s), incoming dated edges, and "first seen in Rebox". Events also carry `key`, `dir`, `precision`, `headline`. `milestone` events are clustered: same entity and milestone `kind`, dated within 45 days of the cluster's earliest, titles similar (token Jaccard ≥ 0.3, or the same normalized money amount) → one event (`at` = earliest, `key` = `milestone-cluster\|<earliest member key>`, title from the most trusted source, then one with an amount, then the longest ≤ 120 chars). Every milestone event carries `sources: [{url, title, layer}]` and `support` = distinct source urls |
| `GET /v0/entities/:id/wiki` | `{content_md, model, generated_at, input_seq, stale: bool}` or 404; with `?missing=null`, an entity without an article answers 200 and `content_md: null` |
| `POST /v0/entities/:id/wiki` | generates (or regenerates if stale) from the entity's public facts + 1-hop neighbors; admin token required unless `WIKI_PUBLIC=true`; returns the wiki |

**Stored counts.** `/v0/stats`, the worker endpoints and the timeseries read three tables that triggers keep in step with every write, never the claims or the change feed: `claim_count` (claims that exist now, by layer, worker and predicate), `entity_count` (un-merged entities that exist now, by home layer and kind) and `activity_hour` (claim writes and first-seen entities per UTC hour, layer, worker and kind; history, so a later delete does not change it). A worker's `claims_total` is the number of claims it holds now, `claims_24h` its writes in the current hour and the 23 before it. Viewers see the counts of the layers they can see (row security); a worker's count is the sum over `slot`.

Grafana reads operational tables directly as role `rebox_metrics` (no access to `claim`/`entity`).

## 15. Many servers, one explorer

A Rebox server holds one graph with its own vocabulary. An explorer served from anywhere can connect to any server by its URL.

| Method + path | Returns |
| --- | --- |
| `GET /v0/server` | `{"rebox": "v0", "copy", "id", "key", "name", "description", "licence", "contact", "access": "public"\|"private", "writes", "joining", "sign_in": [{"id", "name"}], "setup"?, "kinds": [kind], "you": {"role", "can_read", "can"}}` |
| `GET /v0/server/proof?nonce=<32 hex>&origin=<address>` | `{"id", "key", "origin", "signature"}`; 409 when `origin` is not one of `REBOX_ORIGINS` |

- `GET /v0/server`, `/v0/server/proof` and `/health` answer without a token on every server, so an explorer can tell a private server from a missing one. A token that is not valid is still a 401.
- `kinds` is every entity kind the vocabulary mentions, in the order they were added, and empty for a caller who cannot read. `you.role` is `anonymous`, `ingest`, `admin`, `worker` or `user`. `you.can` says what the caller may do (§17); clients test it, not the role. For `user`, `you` also carries `id`, `name`, `avatar`, `graph_role`, `layers` (the private layers this account sees), `local_ids` (§16), `spaces` (the private spaces it may add facts and entries to, §21: `team`, `me`) and, with Team access, `team_ids` (§17).
- `X-Rebox-See: everyone` on a request with an account's token answers it as everyone is answered: `you.role` is `anonymous`, no private layer is read and nothing may be changed. A graph for members only still lets the request in, because there everyone means every member. The security log and the request limits keep counting it as the account. The explorer's lens uses it on such a graph; on a public one it leaves the token out.
- `X-Rebox-See: team` answers an account as the rest of its team is answered: nothing from its own layers (`user/<id>/*`) is read, its own CRM space is a 403, and `you` says `"seeing": "team"` with no `local_ids` and only `team` in `spaces`. It is still that account otherwise, with the same role and rights. A graph from before this existed answers without `seeing`, which is how the explorer knows not to show its answer as the team's.
- CORS: `/v0/*` answers any origin for every method. Callers authenticate with a `Bearer` token and never a cookie, so a page on another origin can do nothing a script outside a browser cannot. `/internal/*` sends no CORS headers.
- The explorer browses the server that served it at `/` and any other server under `/s/<host[:port]>/…`, with the same pages, so a link carries its server. It reaches other servers over https (plain http only for `localhost`). The list of servers and one account token per server live in the browser's `localStorage`; a token is sent only to the server it was entered for (identity, below). Kind colours and the home page's examples come from that server's card and predicates.
- Identity (migration 0010): a server makes one ECDSA P-256 key pair on first use and keeps it in its database, so the identity moves with the data and a server rebuilt from scratch is a new one. `key` is the public key (SPKI DER, base64url) and `id` is `rbxs_` + the first 20 hex of its sha256. The proof's `signature` (r‖s, base64url) is over the text `rebox-proof-v1\n<nonce>\n<origin>`, and the server signs only for the addresses in `REBOX_ORIGINS`, so a proof cannot be passed along from another address.
- The explorer asks for a proof before it sends a saved token to any server other than the one that served it. The first valid proof pins that key next to the token. After that the token goes out only when whoever answers at the address proves the same key; otherwise nothing is sent and the page says the address no longer proves it is that server. Signing in again pins the new key. A server that gives no proof and was never pinned (one from before identities, or one whose `REBOX_ORIGINS` does not list its address) is treated as before.
- Moving: run the server at its new address with that address in `REBOX_ORIGINS`, and keep something answering `GET /v0/server` at the old address with `REBOX_MOVED_TO` set to the new one, so its card carries `moved_to`. An explorer that sees `moved_to` asks the new address for a proof. It re-points its saved entry (name, token and pin) and reopens the same page there only when the proof is valid and, for a server it has pinned, shows the pinned key. Whoever answers at the old address therefore cannot send a signed-in person anywhere but the real server. Without a valid proof the explorer stays where it is.
- The explorer saves each server's `id` and, after following a move, the addresses it used to be saved under. An old link (`/s/<old address>/…`) then opens at the new address without asking the old one. Adding a server by hand whose `id` matches a saved one re-points that entry instead of adding a second: a saved sign-in is carried over only when the new address proves the pinned key.

- **What the browser is told.** Every answer carries `X-Content-Type-Options: nosniff`. An answer to a request that carried a token carries `Cache-Control: no-store`, so nothing between the server and the person keeps it for the next caller. The explorer's pages carry `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` and a `Content-Security-Policy`: scripts only from this server (plus the inline ones in its own `index.html`, by hash), no plugins, no framing, requests and pictures to any address, because the explorer reads other graphs. The explorer turns a value from a graph into a link only when it is an `http(s)` address.

## 16. Accounts and personal layers (migration 0009)

An account is a person who signs in to one server with a token. It reads the public graph plus its own `user/<id>/*` layers, and writes those layers: lists, bookmarks, private notes. No other account and no admin token reads them through the API. An owner can still make a way into an account that has no provider, and then read what that person reads; §18 says how the person sees it.

| Method + path | Effect |
| --- | --- |
| `POST /v0/admin/users {"id", "name?", "role?"}` | owner: creates the account, as a `member` by default → `201 {id, name, avatar, role, status, created_at, last_seen_at, token}`. The token (`rbxu_<id>_<32 hex>`) is shown once; only its sha256 is stored. 409 if the id is taken |
| `GET /v0/admin/users` | owner: `[{id, name, avatar, role, status, created_at, last_seen_at, sign_ins: [{provider, email}], sessions, has_token, token_used_at, assistants}]`: `sessions` is how many browsers are signed in, `has_token` whether the account has an API token |
| `GET /v0/admin/users.csv` | owner: the same as a file, for an access review |
| `PATCH /v0/admin/users/:id {"name?", "role?", "status?"}` | owner: `status` is `active` or `revoked`; revoking ends every session and token of the account for good, and making it active again needs a new sign-in. 409 when it would leave the graph without an active owner |
| `POST /v0/admin/users/:id/token` | owner: replaces the token → `{id, token}`. For a person who signs in with a provider, only the admin token may do this (§18) |
| `DELETE /v0/admin/users/:id/token` | owner: ends the token, for any account; browsers stay signed in. 404 when there is none |
| `GET /v0/me`, `PATCH /v0/me {"name"}` | account: its own row, with `sign_ins` and `sessions` (how many browsers are signed in) |
| `POST /v0/me/claims {"layer", "claims"}` | account: the §5 body without `worker` and `run_id` → `{written, minted}`. `layer` must be `user/<its id>/<source>`, or `firm/<source>` for an editor and up (403 otherwise), and is created on first write |
| `POST /v0/me/forget {"layer", "claims": [{"subject", "predicate?", "object?", "source_ref?"}]}` | account: deletes every claim in that layer matching each item (a bare `subject` matches all of them) → `{deleted, entities}`. A `local:` entity of that layer left with no claims is deleted too |

- An account mints only `local:<kind>:<local_ids><id>` ids, where `local_ids` is `u` + the first 10 hex of sha256(account id) + `-`. A private id can therefore never be the id a public source would mint, nor another account's: an account id whose 10 hex are taken is refused (migration 0024).
- A member may keep 20 layers and 50,000 claims of their own, and 50 MB in their own CRM space (§21); past that a write is a 409, and removing things still works. Editors and up have no limit.
- An account may also write claims about entities it can see. In the fold its claim wins for it alone (§2 precedence), e.g. its own `description` of a public company.
- Claims in a personal layer have no worker and no run (`worker` is null on their facts).
- "Owner" in this table means an account with that role, or the admin token.
- Lists: kind `list`, in a layer such as `user/<id>/lists`. `name` and `description` accept a `list` on every server, whatever its vocabulary. `includes` (list → any entity on this server, props `{note}`) and `includes_remote` (attribute, value `{"server", "server_id", "id", "kind", "name"}` for an entity on another server; `server` is its address when saved and `server_id` its permanent id from the card, absent for a server without one) hold its items; both are private predicates. `POST /v0/query {"find": "list", "where": []}` returns the caller's lists, and `includes` can be filtered on, so an `edge` filter with `dir: "in"` and the list's id finds what a list holds.
- The explorer keeps lists in `user/<id>/lists` with ids `local:list:<local_ids><12 hex>`. Saving a page from the list's own server writes an `includes` edge (`source_ref` = the list id); saving one from another server writes `includes_remote` with that server's origin and id, and `source_ref` = `<server id>|<entity id>` (`<origin>|<entity id>` for a server without an id). Nothing private is copied to another server: before writing `includes_remote` the explorer reads the entity with no token and copies the kind and name from that answer. When the server is private or the entity is not readable without a token, it refuses, and offers only lists kept on the entity's own server. Items copied from a private server before this rule are marked on the Lists page. An item is matched to a saved server by `server_id` first, then by address, including an address the browser has since followed to a new one, so a move neither loses an item nor lets it be saved twice. Its Lists page reads the lists of every server the browser holds an account token for.
- Followed graphs (migration 0040): kind `graph`, in the layer `user/<id>/graphs`, with the private attributes `graph_address` (the server's address), `graph_id` (its permanent id, §15) and `graph_name`. `POST /v0/query {"find": "graph", "where": [], "columns": [{"predicate": "graph_address"}, …]}` returns the caller's own.
- Copying entries to another graph follows the same rule: the explorer reads each entry, and the ones it is linked to, with no token, and writes only what that answer holds. Nothing can be copied out of a private server, nor a `local:` entry, a Team fact or an Only me fact out of a public one. It asks `match` (§19, §21) what the other graph has already, leaves the values there as they are, leaves out fields that graph lacks, and writes the rest with `POST /v0/edits` or `POST /v0/crm/:space/edits`, one change per entry with the note `Copied from <name>` and the entry's page as its source. A person who may only suggest sends one suggestion.
- The explorer keeps one `graph` entity per public server in the person's account on the server that served it, with the id `local:graph:<local_ids><12 hex of sha256(server id, or address without one)>`. Each time that server is opened signed in, the browser's list and the account's are brought together: a graph only in the account is added to the browser, a public graph only in the browser is written to the account, a changed address or name is rewritten, and a graph removed in another browser is dropped unless this browser is signed in to it. Removing a graph forgets its entity. Private servers and tokens are never written there, so after a new browser or a moved explorer the person signs in once to get the list back, and then signs in again to each server that needs it.
- Saved tables (migration 0070): kind `view`, with the private attributes `view_name`, `view_kind` (the kind the table shows) and `view_params` (its address after `?`), in the layer `user/<id>/views`, or in `firm/views` (§17) for one the Team shares. `POST /v0/query {"find": "view", "where": [], "columns": [{"predicate": "view_name"}, …]}` returns those the caller may read. A view made of blocks has `view_kind = "@page"` (§27). The explorer keeps a visitor's saved tables in the browser and moves them into the account at the first visit signed in.

## 17. Roles, the Team space and settings (migration 0020)

An account has one role on the graph. It is read on every request, so a change or a removal counts from the next one.

| Role | `you.can` |
| --- | --- |
| visitor (no account) | nothing beyond reading a public graph |
| `member` | `suggest`, unless writes are closed; `publish` when they are open |
| `editor` | `suggest`, `publish`, `team` |
| `steward` | all of the above, `review`, `vocabulary` |
| `owner` | all of the above, `manage`, `remove` |
| the admin token | `review`, `vocabulary`, `manage`, `remove` (it is not a person, so it writes no facts and reads no private layer. It can make an owner's account or a bot that does, so whoever holds it can reach everything) |

- `suggest` / `publish`: propose, or make, a change to the public graph. `team`: read and write the Team space. `review`: §7, and creating and changing external workers. `vocabulary`: `POST /v0/admin/predicates`. `manage`: settings and accounts. `remove`: take an entity down for good.
- `apps/api/src/auth.ts` `can()` is the only place that maps roles to abilities. A route checks with `requireCan`: 401 when nobody is signed in, 403 when the role does not allow it.
- `apps/api/test/routes-by-role.test.ts` walks every route with every caller and searches each answer for private words. It fails when a route is missing from its list.

**The Team space** is every `firm/<source>` layer. Editors, stewards and owners read all of it and write it with `POST /v0/me/claims` and `/v0/me/forget`; a layer is made on first write. Members do not see it, because on a public graph anyone may become a member.

- Ids minted there look like `local:<kind>:t-<id>` (`you.team_ids`). A Team claim may refer to public and Team entities, never to one in a personal layer.
- Claims people write to a shared layer belong to the built-in worker `people-external-000000`. Its trust is 1, so a person's correction wins over a bot's. It has no token and cannot be changed.
- Each such write adds a row to `edit` (who, the claim, its state before and after), under the same row-level security as `claim`. A fact written this way carries `by: {id, name}`, the person who last changed it.
- `POST /v0/admin/workers` can give a bot `public/*` and `firm/*` layers, never a personal one.

| Method + path | Effect |
| --- | --- |
| `GET /v0/team` | editors and up: `[{id, name, avatar, role}]`, the accounts that share the Team space |
| `GET /v0/settings` | owner: `{name, description, licence, contact, access, access_locked, writes, joining, join_domains}` |
| `PATCH /v0/settings` | owner: any of `name`, `description`, `licence`, `contact` (null = the server's default), `access`, `writes`, `joining`, `join_domains` (§18) |

- `access`: `public` or `private` (members only). A server started with `REBOX_ACCESS=private` stays private: `access_locked` is true and opening it is a 409. Otherwise the setting decides, and is public until an owner changes it.
- `writes`: `open` (members publish directly), `reviewed` (members suggest, stewards decide; the default) or `closed` (only editors and bots write).
- `name` and `description` fall back to `REBOX_NAME` and `REBOX_DESCRIPTION`. Other API instances see a change within two seconds.

## 18. Signing in (migration 0021)

A person gets in through a provider, a link, or the setup link. Whatever the way, the explorer ends up with an account token (§16) and sends it as a `Bearer` token.

| Method + path | Effect |
| --- | --- |
| `POST /v0/auth/start {"provider", "return_to", "challenge", "invite?", "connect?"}` | begins a sign-in → `{url}` to open in the browser. `challenge` is the base64url sha256 of a verifier the page keeps. `connect: true` (account) adds the provider to the signed-in account |
| `GET /auth/go`, `POST /auth/go`, `GET /auth/callback` | the browser's trip to the provider and back. It ends at `return_to` with `#rebox_code=…`, or `#rebox_error=cancelled\|provider_refused\|provider_unavailable` |
| `POST /v0/auth/token {"code", "verifier"}` | → `{id, name, token}`, or `{connected}`. 403 `not_invited`, `wrong_email` or `access_ended`; 404 `invalid_invite`; 400 `invalid_code` |
| `POST /v0/auth/invite {"code"}` | what a link offers → `{role, invited_by, for_email, account, expires_at}` |
| `POST /v0/auth/join {"code", "name?"}` | uses a link without a provider → `{id, name, token}`: a sign-in link always, an invite only on a graph with no provider |
| `POST /v0/auth/sign-out[?others=true\|?everywhere=true]` | account: ends this session; or every other session, the account's token and its unused links; or all of them. With `others`, a caller using the account's token gets a new session as `token` |
| `POST /v0/me/sign-in-link` | account without a provider: a one-day, one-use link to sign in on another device → `{link, expires_at}` |
| `POST /v0/setup {"token", "name"}` | makes the first owner → 201 `{id, name, token}`. 409 once there is one |
| `GET /v0/admin/invites`, `POST /v0/admin/invites {"role?", "email?", "days?", "uses?"}` | owner: open invites; a new one (a member, 7 days, one use by default), whose `link` is shown once |
| `POST /v0/admin/invites/:id/cancel` | owner |
| `POST /v0/admin/users/:id/sign-in-link` | owner: a one-day, one-use link into an existing account → `{link, expires_at}` |

**Who gets in.** A provider identity (issuer + subject) that has an account opens it. Otherwise, in this order: the invite in the link; an open invite for the person's verified address; a rule in `join_domains` (`[{domain, role}]`, role `member` or `editor`); `joining: "anyone"` (as a `member`, public graphs only). Anyone else is a 403 `not_invited` and no account is made. An invite used by someone who already has an account raises their role and never lowers it.

- An email address never names an account, never joins two accounts, and is shown only to owners and to the person. It counts only when the provider says it is verified. A domain rule asks for more: with Google the `hd` claim (a Workspace account of that domain); with the graph's own provider the verified address; X and Cosign give neither.
- `OIDC_TRUST_EMAIL=true` counts the address as verified for a provider that does not say (Microsoft Entra). Use it only with an issuer that holds one organisation.
- Account ids come from the handle, else the name, with a number when taken.

**Sessions.** One made through a provider ends `REBOX_SESSION_DAYS` after signing in, so someone removed at the provider loses access here too. One made with a link has no provider to go back to, so each use renews it. With `REBOX_IDLE_MINUTES` a session also ends when nobody used it for that long; the explorer asks for nothing by itself, so an open tab does not keep one alive. The account's status and role are read on every request.

**Another person's account.** An owner can make a sign-in link or a new token only for an account with no provider. An account that signs in with a provider can be entered by that person alone, or recovered by the operator with the admin token. Either way the person can tell: using a link someone else made, or someone else making a token, ends every session, token and unused link the account had, and adds an entry to `entries` in `GET /v0/me` (`[{by: {id, name}, how: "link"|"token", at}]`, newest first), which the account page shows and no route deletes.

**The account's token** is an API key: signing out ends the session it is sent with, not the token. `others` and `everywhere` end it.

**The flow.** The secret that turns a code into a token never leaves the page that started, so a code on its own is worth nothing. A cookie ties the trip through the provider to one browser. When `return_to` is not at one of `REBOX_ORIGINS`, `/auth/go` first shows a page that names the other site, and goes on only when the person agrees there. A sign-in lasts ten minutes and a code two, each for one use. Codes travel after `#`, so no server log or `Referer` holds them.

## 19. Changing the public graph by hand (migration 0022)

| Method + path | Effect |
| --- | --- |
| `POST /v0/edits {"changes": [Change], "new?": {key: {"kind"}}, "note?", "source?"}` | with `you.can.publish`: writes the changes → `{published: true, entities: {key: id}, action}`. With `you.can.suggest` only: 202 `{published: false, suggestion}`. 409 `exists` with `entities` when a new thing is already on the graph |
| `POST /v0/match {"entries": [{"kind", "name?", "keys?": {predicate: [values]}}]}` | for anyone who can read: whether up to 200 entries from elsewhere are on the public graph already → `{entries: [{same, named}]}` in the same order. `same` is the entry with one of the identity values, or null; `named` holds the ones with exactly that name when there is none. Keys the graph does not know are ignored; nothing is written |
| `GET /v0/edits?by=&limit=&before=` | what people changed lately → `{events, next}` |
| `POST /v0/edits/:id/undo {"note?"}` | takes a whole action back → `{action, kept}` |
| `GET /v0/entities/:id/history?limit=&before=` | everything that happened to one entity, newest first → `{events, next}` |
| `POST /v0/entities/:id/duplicate {"of", "note?"}` | puts the pair in the review queue (§7) → `{review_id}` |
| `GET /v0/suggestions?status=open&mine=&limit=&before=` | stewards: everyone's; anyone else: their own → `{suggestions, next}` |
| `GET /v0/suggestions/:id` | its author, or a steward: one of them, with `entities: {key: id}` once it is accepted: what its new things became |
| `POST /v0/suggestions/:id/accept`, `/decline {"reason?"}` | steward. 409 once it is decided |
| `POST /v0/suggestions/:id/withdraw` | its author |

**Change**: `{"op": "set"|"remove", "subject": T, "predicate", "value?", "object?": T, "valid_from?", "valid_to?"}` where `T` is `{"id"}` or `{"new": key}`. `set` states a fact: it replaces the value of a `one` predicate and adds to a `many` one. `remove` says a fact is wrong, whoever wrote it. To correct one of many values, remove the old and set the new in one request. Identity values may come as people type them (`https://x.com/Jack`); the server normalises them. One request holds up to 200 changes.

- What people write goes to the layer `public/people`, by the worker of §17, so it wins over every bot until another person changes it. `source` becomes the claim's evidence. There is one claim per fact, not per person.
- A new thing gets the id the worker would mint for the same identity (§3), or a random one when it has none. If something of that kind already has the same website, domain or handle, the request is refused with the entity to use. A suggestion that hits this when it is accepted adds its facts to the existing entity, which keeps its name.
- **Suggestions** need a source or a note. They are checked in full when filed (the write is run and rolled back), are visible only to their author and to stewards, and are not claims until accepted. Accepting publishes them under the author's name with `approved_by`. An account can have 100 open, and 100 open duplicate reports.
- `current` on each change of a suggestion is what the public graph says at that moment.
- **History** events have a `type`: `edit` (`id`, `by`, `approved_by`, `via` (the assistant that proposed it to `by`, §30), `note`, `layer`, `undoes`, `undone`, `changes: [{subject, predicate, object, before, after}]`, the first 50 of `total`), `merge` / `split` (`from`, `into`, `by`, `undone`; `/v0/admin/split` takes back a merge that is not undone), and `bot` (`worker`, `source`, `layer`, `facts` first written that day). Row-level security applies: Team edits show only to the Team.
- **Undo** puts back every fact the action changed, as a new action. It is refused while a newer change to any of them stands, except for an import (§22), which leaves those facts as they are and counts them in `kept`. On the public graph a steward may undo anything, and a person who may publish their own; in the Team space anyone in the Team. Undoing the change that created a page removes the page if nothing else mentions it; if something does, the page stays and keeps its name, which `kept` counts too.
- `you.waiting` on the card of a steward counts open suggestions, review items and removal requests.

## 20. Removal on request (migrations 0023 and 0025)

| Method + path | Effect |
| --- | --- |
| `POST /v0/entities/:id/removal-request {"reason"}` | anyone signed in: asks for an entry to be taken down → 201 `{id}`. People without an account use the card's `contact` |
| `GET /v0/removals?status=open` | stewards: `[{id, entity, status, requested_by, requested_at, reason, decided_by, decided_at}]`; `status` is `open`, `done`, `dismissed`, `lifted` or `held`; a held entry also has `found_by: {worker, url}`, and the reason of the takedown whose name it has |
| `POST /v0/removals/:id/dismiss` | steward |
| `POST /v0/entities/:id/remove {"reason"}` | owner: takes the entry down → `{removal_id, entities, claims}`. It cannot be undone |
| `POST /v0/removals/:id/lift` | owner: allows it to be added again, or lets a held entry in. It does not bring anything back: a bot has to send it again |
| `POST /v0/removals/:id/keep-out` | owner: a held entry is the one that was taken down, so it stays out |

- A takedown deletes the entity, everything merged into it and every claim about it in **every** layer, the Team's and people's own included. It also clears what other tables say about it: edits, suggestions, review items, the merge and resolution logs, the frontier, and generated articles about it and its neighbours, and everything the CRM keeps about it (§21). The change feed carries the deletes, so copies can follow.
- It stays down. `removed_key` holds the entity's ids and a sha256 of each identity it had (handle, domain, email…), except a website, which people share with their employer, and any value another entity also has. A write to `public/*` or `firm/*` that names one is left out: a bot gets `removed: n` next to `written`, a person who publishes a 409 `removed`. A member's suggestion is filed as usual, so nobody can use it to find out who asked to be removed; the steward who accepts it gets the 409. A new entity that arrives with a removed identity is blocked whatever its id.
- A name alone does not tell who someone is. When a bot adds a new entity whose only match is the name (same kind, ignoring case, accents and punctuation), nothing is written and the new id is held for an owner, with the bot and its source page but not the name. An editor who adds a namesake by hand gets a 409 `taken_down`, and goes ahead by sending `"taken_down": true` with the change; an import asks the same in its preview (§21, §22). A member is not told: they could use it to find out who was taken down.
- The reason an owner gives is kept with the opaque id. Do not write the person's name in it.
- What it does not reach: files in the raw store (`RAW_STORE`), backups, copies on other servers, and the text of other entries' facts, such as a milestone that names the person. Takedowns made before migration 0025 do not hold names.

## 21. The CRM (migrations 0030 to 0033, 0160)

Private working notes on top of the graph: owners, custom fields, pipelines, notes, tasks and who knows whom, about any entity, public or private. Code: `apps/api/src/crm/`.

**A space is one layer.** `team` is `firm/crm`, shared by everyone with `you.can.team`; `me` is `user/<id>/crm`, for any account. There is one Team space per graph.

- Names, domains, links and other facts are ordinary claims in that layer, so they appear on entity pages, in search and in queries for the people who may read it. What a team keeps *about* an entity is in the `crm_*` tables: predicates are readable by everyone, so a team's field names could not be predicates.
- Every `crm_*` table has `layer_id` and the row-level security of `claim`. Ids are random and say nothing about other spaces.
- Working in Team, the caller's own `user/*` layers are out of sight, so nothing personal can end up in a row the team reads.
- An entry is found by its identity keys (domain, LinkedIn, X, ...) among everything the space can see. Only when nothing matches does the space mint a `local:` id, derived from the strongest key, the space and a secret of the server: two people adding one company at once make one entry, and nobody outside the space can work out its id. A name alone never merges anything by itself.
- When a public entity later appears with the same key, the space's own entity gets `merged_into` and the space's rows move to the public one. This happens on reads, at most once a minute per space. Nobody outside the space can see that it did.
- `entity_id` has no foreign key. If a public entity disappears, the notes stay, with `crm_record.label` as the last known name. A takedown on request (§20) removes them too, and an import leaves out rows about anything taken down.
- Editors write entries, cards, notes, tasks, ties and imports. Stewards also change fields, pipelines, templates and currency, other people's notes, and undo other people's imports. In `me` the caller may do everything.

All paths are under `/v0/crm/:space`, where `:space` is `team` or `me`. 401 without an account, 403 without the ability. Removing many things is a `POST …/remove`, because a DELETE body is dropped by some proxies.

| Method + path | Effect |
| --- | --- |
| `GET /` | `{space, can_manage, field_types, currency, fields, pipelines, has_tasks, people, former_people, templates}` |
| `PATCH / {"currency"}` | three-letter code, for display |
| `POST /templates {"template"}` | adds a template's fields and pipelines; ones already there by name are left alone |
| `POST /fields {"kind" or "pipeline_id", "name", "type", "options?", "target_kind?", "inverse_name?"}`, `PATCH /fields/:id {"name?", "options?", "inverse_name?", "position?"}`, `DELETE /fields/:id` | a field on every entry of a kind, or on every card of a pipeline; its types are below. The type and `target_kind` cannot change |
| `POST /pipelines {"name", "kind", "stages?", "layout?"}`, `PATCH /pipelines/:id {"name?", "stages?", "layout?", "position?"}`, `DELETE /pipelines/:id` | `layout` is `board` (the default) or `list`. `stages` is the whole list in order: `[{id?, name, color, type: open\|won\|lost}]`. Leaving out a stage that has cards is a 409 |
| `POST /shortlists {"name", "kind", "entities?"}` | stewards: a pipeline with `layout: "list"`, outreach stages, a text field "Team note" and a card for each entity, all or nothing → `{pipeline, added}`. 409 when a pipeline has the name |
| `GET /pipelines/:id/cards?owner&stage&after&limit` | `{pipeline, stages: [{id, count, total}], cards}`. `limit` is per stage (200); `stage` + `after` page through one |
| `POST /pipelines/:id/cards {"entity", "stage?", "title?", "value?", "owner?", "values?"}` | one entity can have several cards on a pipeline: one per round. On a `list` it has one, and a second is a 409 |
| `POST /pipelines/:id/cards/many {"entities", "stage?"}` | up to 500; a card for each one that has none there yet → `{added, already}` |
| `PATCH /cards {"ids", "patch": {"stage?", "before?", "title?", "value?", "owner?", "values?"}, "revisions?": {<card id>: revision}}` | up to 500 cards of one pipeline. `before` is a card id, or null for last. 409 `stale` when a card is no longer at the revision given, with those `cards` as they are now; then nothing has changed |
| `POST /cards/remove {"ids"}` | → `{deleted, restorable: true}`. What the cards were stays in their `card_removed` event |
| `POST /cards/restore {"ids"}` | puts removed cards back with the same id, stage, place, owner and fields → `{restored, already}`. What was deleted since (a field, an option, an entry) is left out. On a `list`, an entry that somebody added again stays as it is and counts as `already`. 404 when one of them was not removed here |
| `POST /entries {"entity"}` or `{"kind", "name?", "keys?": {"domain": "acme.com"}}`, plus `"owner?"`, `"values?"` | adds to the space → `{id, created, added}` (`created`: a new private entity) |
| `POST /edits {"changes": [Change], "new?", "note?", "source?"}` | the body of `POST /v0/edits` (§19), written where only the space reads it → `{published: true, entities, action}`. `set` puts the space's own fact in front of the public one; `remove` takes back only what the space itself said. A subject or object may be any entity the space sees, `local:` ids too. A new entity gets the space's `local:` id; 409 `exists` with `entities` when the space already sees one with the same key. In `team` it is one action in the entity's history, which `POST /v0/edits/:action/undo` takes back |
| `POST /match {"entries"}` | `POST /v0/match` (§19), answered with what the space sees |
| `GET /entries/:id` | `{id, in_space, owner, added_by, added_at, last_touch, values, linked, cards, notes, tasks, known_by}`; works for any visible entity |
| `PATCH /entries/:id {"owner?", "values?", "linked?"}` | adds the entity to the space if needed. A value may be an option's label, `"$1.2M"` or `"3/14/2026"`; null clears it. `linked` is `{<field id>: {"add?": [ids], "remove?": [ids]}}` |
| `POST /entries/remove {"ids"}` | takes entries out with everything kept about them, and deletes an entity that only the space knew |
| `PUT /entries/:id/tie {"strength": 0-3, "context?"}` | how well the caller knows this person |
| `GET /notes?entity&cursor&limit`, `POST /notes {"type?", "body", "happened_at?", "entries"}`, `PATCH`, `DELETE /notes/:id` | `type`: `note`, `call`, `meeting` or `email`. The newest one that has happened sets the entry's last touch |
| `GET /tasks?entity&assignee&status`, `POST /tasks {"title", "due_on?", "assignee?", "entries?"}`, `PATCH /tasks/:id {"done?", ...}`, `DELETE /tasks/:id` | assigned to the caller unless `assignee` says otherwise (null = nobody) |
| `GET /activity?entity&cursor&limit` | who changed what, newest first |
| `GET /export.csv?kind` or `?pipeline`, `GET /export.json` | one table, or everything in the space |

**Shortlists.** A shortlist is a Team pipeline shown as a list; assignee is the card's `owner`, status its stage, next step the entry's earliest open task.

- A card's `revision` covers what people set on it: stage, title, value, owner and fields. It does not change when a card is moved within its stage or a task is added. Without `revisions` the last change wins, as before.
- A shortlist and a person's own list (§16) never follow each other. The explorer copies chosen entries from one to the other. To the team it copies no list name, note or `local:` entry of the person's; to their own list it copies only `rbx:` entries, without anything the team keeps about them.
- There is no link to a shortlist. To show a part of it outside, a member copies entries to a list of their own and shares that snapshot (§25).

| | Shortlist, assignee, status, notes, tasks | A member's own copy | The link |
| --- | --- | --- | --- |
| Editor, steward, owner | reads and changes | only their own | reads |
| Member, or somebody taken off the team | no | only their own | reads |
| Visitor on a public graph | no | no | reads the reviewed title and public entries, until it is revoked |
| Visitor on a private graph | no | no | no |

**Field types.** `GET /` lists the ones a server has as `field_types`; without that list they are the first ten here.

| Type | Stored as | Also read from |
| --- | --- | --- |
| `text`, `url`, `date` | string (`date`: `YYYY-MM-DD`) | `"3/14/2026"`, `"acme.com"` |
| `number`, `currency` | number | `"1.2M"`, `"$1,500"` |
| `checkbox` | boolean | `"yes"` |
| `select`, `multi_select` | option id, or a list of them | labels, separated by `;` |
| `member` | account id | a name nobody else has |
| `entry` | entity id | in a CSV, a name that exactly one entry of `target_kind` has |
| `entries` | a list of entity ids, at most 500 | the same, separated by `;` |
| `percent` | number, 12.5 for 12.5% | `"12.5%"` |
| `rating` | 1 to 5 | `"4/5"`, `"★★★★"` |
| `email`, `phone` | string | `"mailto:…"`, `"tel:…"` |

- `target_kind` limits a field that holds entries to one kind. `inverse_name` is what the field is called on their pages: a deal's "Referred by" is "Deals referred" on the person. Without it nothing shows there.
- `linked` on `GET /entries/:id` is that other side: `{<field id>: [{entity, card}]}`, at most 200 in all, `card` being null unless the field is on cards. It can be changed from there too, for a field on entries. Table `crm_link` has one row per entry held; a trigger on `crm_value` keeps it.
- A value takes only entries the space can see. It follows a merge, and an entry that is deleted or taken down leaves every value it was in.

**Imports.** The client reads the file and sends rows, at most 500 per request.

1. `POST /imports/preview {"kind", "pipeline_id?", "mapping", "options?", "rows"}` writes nothing → per row `{key, name, action: create|update|skip, match, others, adds, problems}`. Rows with the same `key` become one entry. `others` are entities that could be meant, such as one with the same name. `adds` are the linked entries that are not there yet, `{kind, name}`. `taken_down` are new entries, the row's own or linked ones, with the name of something that was taken down (§20); they are left out unless `options.taken_down` is true.
2. `POST /imports` with the same body, `filename?` instead of `rows` → `{id, ...}`; creates the new fields the mapping asks for (stewards only).
3. `POST /imports/:id/rows {"offset", "rows", "decisions?"}` for each batch → `{created, updated, skipped, problems}`. `decisions` maps a row number to an entity id, `"new"` or `"skip"`. Sending a batch again changes nothing more.
4. `POST /imports/:id/finish`. `POST /imports/:id/undo` takes back what it added and puts back values it replaced; an entry someone has worked on since stays, and `kept` counts those.

- `mapping` has one item per column, or null to leave it out: `{to: name}`, `first_name`, `last_name`, `{to: fact, predicate}`, `{to: field, field}`, `{to: new_field, name, type}`, `owner`, `stage`, `value`, `note`, `{to: link, predicate, by: "name" or an identity predicate}`, `{to: link_prop, predicate, prop}`, and `{to: link_from, predicate, kind, by}` for a link that starts at the other entry (a book's author `wrote` it). `;` separates several names in one cell of a link.
- `options`: `overwrite` (default false: only what is empty is filled, on an entry and on its card), `match_names` (default false: an exact, unique name is a suggestion, not a match), `date_order` (`mdy` or `dmy`), `taken_down` (default false: see `taken_down` above).
- The names of entries, fields, options, pipelines and stages are one line: a line break or control character in one becomes a space.
- An amount that names another currency than the space's (`€3M`, `3M EUR`) is left out and listed under `problems`: nothing converts it.
- A value that is not in a field's list (`meta.options`) is left out and listed under `problems`; capital letters do not matter.
- A CSV cell that a spreadsheet would run as a formula is exported with a leading `'`, which an import takes off again.

**In `POST /v0/query`** (§6), so team knowledge and facts combine in one question. `space` is `team` unless given.

- Filters: `{"crm": {"tracked": bool}}`, `{"crm": {"pipeline", "stages?", "not?"}}`, `{"crm": {"owner": id or null}}`, `{"crm": {"touched_since": date, "not?"}}`, `{"crm": {"field", one or more of "in": [..], "gte", "lte", "contains", "empty": bool}}`. "On the pipeline" is true if any card is.
- Columns: `{"crm": "owner" | "last_touch" | "pipelines" | <field id>}`; the cell's key is `crm:<name>`. A field that holds entries has one item for each, with its `entity`. `sort` takes the same, with `order`.
- A field or pipeline that the caller cannot see, or that belongs to another space than `space` names, is a 400, "no such field".

## 22. Importing a CSV into the public graph

Editors and up. A member may not, even where public editing is open (§17): a file is too much at once for the stewards to watch. Rows are read and matched as in §21, but against the public graph only, and `mapping` has none of the Team's targets (`stage`, `value`, `owner`, `note`, fields). A private predicate is refused.

| Route | |
| --- | --- |
| `POST /v0/imports/preview {"kind", "mapping", "options?", "rows"}` | writes nothing → `{rows}` as in §21 |
| `POST /v0/imports/:id/rows {"kind", "mapping", "options?", "offset", "rows", "decisions?"}` | writes one batch → `{created, updated, skipped, problems}` |

- The browser makes `:id`: `import-` and 16 to 40 of `[a-z0-9]`. It is the `action` of every edit the import makes (§19), so all batches are one event in history, under the name of the person who imported, and `POST /v0/edits/:id/undo` takes all of it back.
- Sending a batch again changes nothing more. An id that someone else used, or that was undone, is refused.
- Facts go through the same writer as every edit by hand, so removed entries (§20) stay out.

## 23. Assistants over MCP (migrations 0080, 0081)

`POST /mcp` speaks the Model Context Protocol over streamable HTTP, in its 2026-07-28 form and in the ones from 2025, without sessions. One message a request; GET and DELETE are 405. `apps/api/src/mcp/` holds it.

**Who is asking.** Without a key it is a visitor: a public graph can be read by any assistant, and a graph for members only answers 401. With a key (`rbxa_<assistant id>_<32 hex>`, as a Bearer token) it is the account that made the key, seeing as much as the key was made for. An assistant that signs in (below) gets such a key too, good for an hour:

| `sees` | Is answered as |
| --- | --- |
| `everyone` | `X-Rebox-See: everyone` (§15): what a visitor sees, or on a graph for members only what every member sees |
| `team` | `X-Rebox-See: team`: the Team space too, never the account's own. Only editors and up can make one |
| `me` | the account: all it sees |

| Method + path | Effect |
| --- | --- |
| `GET /v0/me/assistants` | account: `[{id, name, sees, writes, from, created_at, last_used_at}]`. `from`: the site of one that signed in, `localhost` for one on a computer, null for one with a key |
| `POST /v0/me/assistants {"name", "sees", "writes?"}` | account: connects one → `201 {…, key}`. The key is shown once; only its sha256 is stored. At most 50 |
| `DELETE /v0/me/assistants/:id` | account: ends it at once |

- A key works at `/mcp` and `/mcp/me` and nowhere else, and no other token works there.
- The account's role is read on every request, so a key never sees more than the person can now. Whatever ends all of an account's other access (revoking it, a sign-in link made by someone else, signing out other devices) ends its assistants.
- Owners see in `GET /v0/admin/users` which accounts have assistants that see more than everyone does, and in the security log each one connected or ended (`assistant.connected`, `assistant.ended`).

**Signing in.** Claude on the web, and others that cannot be handed a key, use OAuth 2.1 as MCP describes it. `apps/api/src/mcp/signin.ts` holds it.

1. `/mcp` answers a visitor to a graph for members only with 401 and `WWW-Authenticate: Bearer resource_metadata="…"`. On a public graph `/mcp` answers visitors, so `/mcp/me` is the same door that always asks who it is.
2. The program reads `/.well-known/oauth-protected-resource/mcp` (or `/mcp/me`) and `/.well-known/oauth-authorization-server`, open on every graph, and sends the person to `/connect` in the explorer.
3. There the person, signed in as usual, picks a name, `sees` and `writes`, the same choice as for a key.
4. The program trades the code it gets for a token (`rbxa_…`, one hour) and a refresh token (`rbxr_…`), and each refresh token for the next pair.

| Method + path | Effect |
| --- | --- |
| `POST /v0/assistant-requests {"request"}` | account: checks the query of `/connect` → `{from, name, local, decline}`. `from` is the site that vouches for the program, `name` only what it calls itself, `decline` where a no goes |
| `POST /v0/assistant-requests/approve {"request", "choice": {"name", "sees", "writes?"}}` | account: → `{go}`, the program's address with a code. Logged as `assistant.connected` |
| `POST /v0/auth/assistant` | anyone, form-encoded, no secret: `authorization_code` with its `code_verifier`, or `refresh_token` → `{access_token, token_type, expires_in, refresh_token}`; errors as in RFC 6749 |

- Programs are not registered. `client_id` is an https address that describes the program (a Client ID Metadata Document). The server reads it only for somebody signed in, only at public addresses, without following redirects, at most 16 KB. The answer goes only to an address listed there, on the same site, or on the person's own computer at any port. For that last kind `/connect` says that any program could be asking.
- A code lasts five minutes and works once. PKCE with S256 is required.
- A refresh token that is used again after its successor was ends the assistant (`assistant.ended`, reason `token_reused`). Within a minute it is only refused, and while the successor is unused it gives another pair, since the first answer may have been lost. One that has not been back for 90 days has to ask again.
- Claude on the web calls from Anthropic's network, so it can only connect to a graph with an address and a certificate that work on the internet. Claude Code signs in from the person's own computer.

**Tools.** `about_graph`, `search`, `get_entry`, `find_entries`, `explore_graph`, `inspect_sources` and `resolve_identity` for everyone. Use `read_pipeline` for a visible private space. `add_note` requires `writes`. `try_view` runs the blocks of a view (§27) without saving; with a private space in sight, `list_views` and `read_view` read the saved ones; with `writes`, `save_view` and `delete_view` keep them, and `suggest_changes`, `read_suggestions` and `withdraw_suggestion` propose changes to facts (§30).

- A tool has no access of its own. It calls the routes in this document inside the same process, as the caller, so row-level security and every check on a role hold for it as they do for a browser. A new tool must do the same.
- Answers are JSON in words a person uses, and each fact says `who_can_see` it: Everyone (All members), Team, Only me. Entries say it when it is not everyone.
- `writes` allows notes and views (§27) in the spaces the key sees, and proposing changes to its own person (§30). There is no way for an assistant to change a fact, or to put anything where everyone sees it. So a page that tries to talk an assistant into telling what it knows finds no tool here to do it with: a proposal is read by that person alone until they approve it. A note keeps the assistant's name in `via`, beside its `author`.
- Limits (§52): a question counts once, as a search does, however many routes it takes to answer.

## 24. Connections (migration 0034)

A connection belongs to one person, reads one outside source every hour, and never writes to a `public/*` layer. The first type is `calendar`, read through its private iCalendar link; it needs no app at Google or anywhere else.

| Method + path | Effect |
| --- | --- |
| `GET /v0/connections` | the caller's own: `{connections: [{id, type, name, share, synced_at, error, meetings}]}` |
| `POST /v0/connections {"type": "calendar", "link", "share?"}` | editors and up: reads the calendar, then keeps the connection; 400 says what is wrong with the link |
| `PATCH /v0/connections/{id} {"share"}` | changes what is shared, also for what is already there |
| `POST /v0/connections/{id}/sync` | reads it now |
| `GET /v0/connections/{id}/people` | who the caller met that is not in the space: `{people: [{email, name, entity, times, last_at}]}`, at most 100 |
| `POST /v0/connections/{id}/people {"emails"}` | adds them, with their meetings |
| `DELETE /v0/connections/{id}` | removes it, what it read, and what it shared |

- `share` says who sees a meeting. `when` (the default): the team sees who met whom and when. `title`: the team sees its title too. `me`: it goes to the person's own space, and the team sees nothing.
- What was read stays in the person's own layer (`user/<id>/crm`, tables `crm_connection` and `crm_connection_item`), other guests and titles included. What is shared is copied to `crm_meeting` in the space, one row for each entry and meeting. `GET /v0/crm/{space}/entries/{id}` lists them as `meetings`, and they count towards `last_touch` and `known_by` (§21). `own_title` there is a title only the caller sees.
- An address stands for the entry of the space that has it as `email`, or in a Team field of type email, and for the company with its `domain`. The lookup sees only what the space sees. Entries that are not in the space are never added by themselves.
- Left out: events marked private or confidential, cancelled or declined, all-day events, meetings with nobody outside the person's own firm, and those with more than 25 people. It reads from a year back to 60 days ahead, and keeps older meetings it has read before.
- Google's secret address says who was invited. A link that does not is refused.
- The link is a secret: no route returns it and no message repeats it. It is stored as it is, so whoever can read the database can read the calendar.
- The server follows only `https` links to public addresses, on port 443, at most 20 MB and three redirects. `REBOX_ENV=dev` lifts this.
- Somebody who leaves the team keeps their connection but it is no longer read. They can still remove it.
- With `X-Rebox-See: team` (§15) these routes answer 403, as the person's own space does.
- Another source is one file that returns the same items as `apps/api/src/connect/calendar.ts`.

## 25. Programmable graph (migrations 0090–0094)

[Graph queries and examples](GRAPH.md) define the public request shapes, limits, time semantics, and source verdicts. HTTP and MCP use the caller's view and the same canonical IDs as the entry page.

- `POST /v0/graph` reads one of `shared`, `path`, `similar`, `overlap`, `discover` or `monitor`. A result has `entity` and `facts` with optional `context`. A response with `truncated: true` is partial. Follow `next` for paged discovery. Saved questions use `view_kind = "@graph"` and URL-encoded `view_params` (§16).
- `POST /v0/resolve` accepts `{kind, keys?, name?}` and returns `{status, id, candidates, ignored}`. A name alone can only suggest candidates. `POST /v0/match` sets `review: true` for conflicting identifiers.
- `POST /v0/evidence` accepts `{subject, predicate, object?, value?, offset?}`. Pass the complete value when a key has an episode, or for a many-valued attribute. The response includes up to 40 `sources` and a `next` offset.
- A repeated link's `value.episode` is a stable 1–100 character key matching `[a-zA-Z0-9_.:-]+`. Preserve it across sources, corrections and withdrawals. The original link may omit it. Server timestamps distinguish recording from valid dates, and worker rechecks keep the last successful check of a source version.
- `POST /v0/me/list-share` takes `{list, action, revision?}`. A signed-in owner uses `preview`, then `share` with the preview's revision, or `revoke`. `POST /v0/shared-list` takes `{token}`. The list must belong to an active account. Private graph membership is still required. Only the reviewed title and public entry IDs are stored for the reader. Names are resolved in the public view on each read. The security log records `list.shared` and `list.revoked` without the link.

## 26. Programs that keep a graph up to date (migrations 0100, 0101)

[The Rebox protocol](PROTOCOL.md) defines app keys, `POST /v0/vocabulary`, `POST /v0/sync` and `GET /v0/live`.

- Sync writes ordinary claims to `user/<id>/<source>` and `firm/<source>`, with the `source_ref` `sync:<account>` (`sync:<account>:<hash>` for one of many values). `POST /v0/me/claims` refuses that prefix. The writes are not edits by hand: they leave no row in `edit`, and `by` on a Team fact comes from the `source_ref`.
- `apps/api/src/routes/apps.ts` lists every route an app key opens. A new route is closed to them until it is added there.
- A place in the live stream is `(change.tx, change.seq)`, read up to the oldest transaction that is still running. One that runs for long holds the stream back for everyone, so keep writes short.

## 27. Views made of blocks (migration 0110)

A view can be a page of blocks. A block is a question in the terms of §6 or §25 and a way to show its answer. The page is data: a program makes one with the calls below, the explorer draws it at `/v/:id`, and whoever opens it is answered with what they may see.

The page is a row of `view_page`, since a claim is too small for it. It belongs to a `view` entry (§16) with `view_kind = "@page"` in `user/<id>/views` or `firm/views`, so it is listed with the other saved views and goes when the entry does. `view_params` holds a mark that is new at every save, which puts each change into the feed (§6, §26).

| Method + path | Effect |
| --- | --- |
| `GET /v0/views` | `{views: [{id, space, name, description?, updated_at, changed_by, via, blocks}]}` that the caller may read; `blocks` is how many. `via` is the assistant that made the last change for `changed_by` |
| `GET /v0/views/:id` | one, with its `blocks` and `can_undo` |
| `POST /v0/views {"space", "name", "description?", "blocks"}` | account: makes one, for `me` or for the `team` (editors and up) → 201 |
| `PUT /v0/views/:id {"name", "description?", "blocks"}` | whoever may write its space: replaces it |
| `POST /v0/views/:id/undo` | swaps it with what it was before the last change; again, back |
| `DELETE /v0/views/:id` | deletes it |
| `POST /v0/views/run {"block", "tz?", "cursor?"}` | anyone who may read: answers one block, saved or not. Counts as a search (§52) |

App keys (§26) open the reads and `run`.

| `show` | Takes | Answer |
| --- | --- | --- |
| `text` | `text`, in Markdown | nothing |
| `number` | `query: {find, where}` | `count` |
| `table` | `query: {find, where, columns, sort, limit}` | as `POST /v0/query`; `next` goes in `cursor` |
| `board` | the same `query`, `group: {predicate, dir?}` | the rows, with the group among their cells |
| `timeline` | `query: {find, where, columns, limit}`, `date`: a date field | the rows, latest first |
| `chart` | `query: {find, where, limit}`, `group: {predicate, dir?, by?}` | `groups` (§6) |
| `graph` | `query: {find, where, limit}`, `links: [{dir, predicates}]` | as `POST /v0/graph`; the links are in each result's `context` |
| `connections` | `question`: a body of `POST /v0/graph` | its answer |

- Every block may have a `title`, a `note` and a `width` (`full` or `half`). At most 24 blocks and 64,000 characters of JSON a page, and 300 pages a space.
- In `gte`, `lte`, `from`, `to` and `since` a date may be `now`, `today`, `week`, `month` or `year` (the start of each, where the person is), with an offset in `min`, `h`, `d`, `w`, `m` (months) or `y`: `today-7d`, `month-1m`, `now-15min`. It becomes a date each time the block runs. `lte` on a day includes that day.
- A page is saved only when all its questions can be asked. The error names the block.
- The explorer asks again a moment after something changes, and each minute.

**Questions to fill in.** A `connections` block whose `question` has places left open, plus the inputs that fill them, is a reusable question. It is kept in a template file, which a steward can install on a running graph (migration 0140, [TEMPLATES.md](TEMPLATES.md)). Filled in, it is an ordinary body of `POST /v0/graph`, and it is saved as a block here or as an `@graph` view (§16) like any other. So a saved answer never depends on the definition it came from, and does not change when that does.

## 28. Following a public graph (migrations 0120, 0121, 0123 and 0200)

A graph can keep a live copy of a public one, such as a firm's own server of an open graph, with everything private to it on top. People then ask only their own server, so the public graph never learns what they look at, and one question can span both. `apps/api/src/upstream/` holds it.

| Method + path | Effect |
| --- | --- |
| `GET /v0/upstreams` | anyone who can read: `{upstreams: [{id, name, address, layer, state, copied, heard_at}]}`, and for an owner `error` and `skipped`. `state` is `copying` (the first time; `copied` entries so far), `live`, `stuck` (it is tried again) or `ending` |
| `POST /v0/upstreams {"address"}` | owner: starts → 201. 400 says why the graph there cannot be followed |
| `DELETE /v0/upstreams/:id` | owner: stops, and takes the copy out |

- **What is copied** is what the public graph says (PROTOCOL.md, "Copy"), not its sources one by one. It goes to a layer of its own, `public/<name>`, by a bot of its own with trust 0.9: over other bots, under people, and under everything in a private space (§2). The first evidence of each fact is the entry's page there.
- **Copies are not passed on.** A graph hands out only what it says itself, so what it has from another graph has to come from that graph. Without this, two graphs that follow each other would keep withdrawn facts alive, and a bot could not correct its own graph. An entry that the other graph only links to, or has no name for, comes with the name and identities it knows it by (`known_as`). A second bot of the copy's layer writes those, with trust 0: anyone who names the entry wins, and they are never handed on.
- **Ids are the same on both.** An entry that this graph's own bots or people had under another id is merged into the copy's when a website, handle or other identity says that they are the same (§4), by the rules of §21. A private entry is joined by its own space, as always.
- **It stays current.** The server listens to the other's stream and reads each changed entry again, so new facts, corrections, withdrawals, merges, splits and takedowns arrive within seconds. After a break it goes on where it was. One API process follows a graph at a time.
- **This graph has the last word on itself.** A merge or split made here by a steward stands. What was taken down here (§20) stays out.
- **When something goes there, it goes here,** also when all that was said about it is withdrawn, with one exception: an entry somebody here has said something about stays, with what they said and no more, so it may have no name.
- **Words.** Kinds and fields the other graph has are added here. A field that exists here with another shape is left out and listed under `skipped`.
- **Who is answering.** The graph has to prove its identity (§15) when it is added, and again before each connection. Another graph at the same address is not read. The address must be https and public, except in development.
- Only a graph that is open to everyone can be followed. Following says nothing about this one: no key, no name.

**Sending back.** A person can pick facts from here and send them to the public graph.

| Method + path | Effect |
| --- | --- |
| `PUT /v0/upstreams/:id/key {"key"}` | owner: an app key made there with `edits` (PROTOCOL.md, "Connect"), or null to forget it. It is tried there first. For an owner the list then has `key: {name, can, error}`, and for the team `sends`: `suggest`, `publish` or null. The key itself is never shown again |
| `GET /v0/upstreams/:id/offers?entity=` | steward: `{entity, page, as, why, offers: [{key, op, predicate, value, object, valid_from, valid_to, layer, now, why, waiting}]}` |
| `POST /v0/upstreams/:id/send {"entity", "keys", "as", "note?", "source?"}` | steward: sends the offers with these keys → 201, as one of `sent` |
| `GET /v0/upstreams/:id/sent?entity=&before=` | team: `{sent: [{id, entity, facts, note, source, status, reason, page, by, at}], next}` |
| `POST /v0/upstreams/:id/sent/:n/withdraw` | steward: takes back a suggestion nobody has decided on |

- **The role is the key's.** With a key that suggests, or whose account may not do more, each send is a suggestion that a steward there decides on (§19). With one that publishes, of an editor or owner there, it counts at once. `as` is what the person was told; when the key's role has changed, the answer is a 409 `other_role` and nothing is sent.
- **Nothing leaves by itself.** Offers are what the caller sees here about one entry that the public graph does not say, or says otherwise (`now`); `layer` says who sees it today. An offer with `op: "remove"` is a fact of theirs that somebody here has said is wrong. Only the offers named in `keys` are sent, with the note and source the person typed. Who sent it and where the fact came from stay here. A `key` changes with the fact, so nobody sends what they have not seen (409 `changed`).
- **What cannot go** has a `why`: `no_field` (the graph there has no such field, or it is private), `no_object` (the entry it links to is not there; send that first), and for the whole entry `no_kind`.
- **An entry that is only here** goes as a new one, and then its name has to be among what is sent. Once it is there and copied, the two are one entry here, with what stayed private on top. When the graph there has it already, the two are joined at once and the answer is a 409 `exists`.
- **Status** is `waiting`, `accepted`, `declined` (with their `reason`), `withdrawn`, `published`, `sending` (no answer came, so it may have arrived) or `lost` (the key used now cannot see that suggestion). The server asks about waiting ones as long as it follows the graph.
- Only a person can send: not an assistant, an app or a bot. The security log records each send, without what was in it. A takedown here (§20) deletes the record of what was sent about the entry, not what is there.

## 29. Monitors that go on with the browser closed (migration 0130)

A signed-in person can have the server watch a list for them: "tell me when somebody on it leaves a job". It looks while every browser is closed, and what it finds waits for them. Nothing is sent anywhere. A saved view (§16) is never watched by itself; only this call starts one. `apps/api/src/monitors.ts` holds it.

| Method + path | Effect |
| --- | --- |
| `GET /v0/me/monitors` | `{monitors: [Monitor]}`, the caller's own |
| `POST /v0/me/monitors {"question"}` | starts one → 201. The same question again gives the one there is → 200. At most 20 an account |
| `GET /v0/me/monitors/:id` | one `Monitor` |
| `PATCH /v0/me/monitors/:id {"paused"}` | pauses it, or goes on. What was recorded during the pause is then found |
| `DELETE /v0/me/monitors/:id` | stops it and forgets what it found |
| `GET /v0/me/monitors/:id/events?unread=true&limit=<1-100>&cursor=` | `{monitor, events: [Event], next}`, the last noticed first |
| `POST /v0/me/monitors/:id/read {"events": [id], "read": true}` | marks up to 100 events read, or unread with `false` → the `Monitor`. Dismissing an event is reading it, and holds on every device |

The question is that of `POST /v0/graph` (§25), and only this much of it can be followed:

```json
{"question": {"op": "monitor", "network": {"list": "local:list:u5f0c2a91be-7d10"}, "predicate": "worked_at", "event": "ended", "during": {"from": "2024-01-01"}}}
```

`during` is required, with a fixed `from`, `to` or both. It is about when something happened, not when it was noticed. A date that moves (`today-7d`), a network, single entries, `updated` and `since` are a 400 that says so. A list the caller cannot see is a 404.

```json
{"monitor": {"id": "k3v7m2qpxw4ztc5n", "question": {"op": "monitor", "network": {"list": "local:list:u5f0c2a91be-7d10"}, "predicate": "worked_at", "event": "ended", "during": {"from": "2024-01-01"}},
   "list": {"id": "local:list:u5f0c2a91be-7d10", "kind": "list", "name": "Prospects"}, "state": "active", "answer": "complete",
   "created_at": "2026-12-26T04:40:00.000Z", "checked_at": "2026-12-26T09:12:30.000Z", "unread": 1},
 "events": [{"id": "b6yq2hs4fjr7udna", "event_at": "2024-03-01T00:00:00.000Z", "noticed_at": "2026-12-26T09:11:52.000Z", "read": false,
   "entity": {"id": "rbx:person:ana", "kind": "person", "name": "Ana Lopez"}, "facts": [{"predicate": "worked_at", "…": "as in POST /v0/graph"}]}],
 "next": null}
```

| `answer` | Meaning | `unread` |
| --- | --- | --- |
| `waiting` | the server has not looked yet | 0, or what was found before |
| `complete` | it has looked at everything; `checked_at` says when | the number |
| `partial` | there was more than one question reads: at most 500 entries of a list and 12,000 links | what is known; there may be more |
| `failed` | the last look went wrong. It is tried again | what is known, or null |
| `unavailable` | the list is gone, or the caller may not see it any more. `list` is null | null |

- **What is an event.** A link of someone on the list ended (or started) on a date inside `during`, and Rebox recorded that after the monitor began. A date in the future is one when it comes. An unknown date never is, nor is another title, a second source for the same date, or what somebody newly added to the list did before.
- **Once.** An event is known by its monitor, its link with the link's `episode`, and its date. A changed date is a correction of the same event, which keeps its id and stays read, unless the server had seen the link without an end in between; then it is another departure. Two periods with different episodes are two events.
- **What its owner sees** is asked of the graph again at every read, as they may see it then. A withdrawn fact, a hidden link, an entry that was taken off the list or down, or a list that was deleted is gone from the events and from `unread` at once. The database keeps ids, dates and whether it was read, never a name or a title.
- **Whose eyes.** Each look has the role and layers its owner has at that moment, never a session, a key or more than that. A closed account is not looked after. Apps, assistants and `X-Rebox-See: team` do not reach monitors.
- **How often.** The server looks for due monitors every 15 seconds, and at one monitor once a minute at most. It asks the graph only when the change feed (§26) has something about the relationship, the list or a merge, and otherwise once an hour.
- **When it goes wrong.** Only a whole answer counts as progress. After a failed or partial one the next look starts from the last whole one, after 1, 5, 15 and then 60 minutes. A monitor is held by one process at a time, for five minutes at most, so a restart or a second process neither skips nor repeats an event.
- **Kept.** Events are kept as long as the monitor. The memory of one that is no longer true goes after 180 days.
- Its `GET`s count as searches (§52).

## 30. Changes an assistant proposes (migration 0210)

A person tells their assistant some news. The assistant proposes what it changes in the graph as one set, and the person approves all of it or some of it. `apps/api/src/proposals.ts` holds it.

| Method + path | Effect |
| --- | --- |
| `POST /v0/me/proposals {"who": "everyone"\|"team"\|"me", "changes", "new?", "note?", "source?", "replaces?"}` | an assistant with `writes`, from inside `/mcp` only: `changes` and `new` as in `POST /v0/edits`, at most 50. `who` would see the facts → `201 Proposal`. `replaces` withdraws an earlier one of its own |
| `GET /v0/me/proposals?status=open&limit=&before=` | account: what its assistants propose → `{proposals, next}`. `status`: `open`, `decided`, `withdrawn` or `any` |
| `GET /v0/me/proposals/:id` | account |
| `POST /v0/me/proposals/:id/approve {"changes?": [position], "taken_down?"}` | account: writes those changes, or all that are open → `{proposal, published, entities, action}` |
| `POST /v0/me/proposals/:id/decline {"changes?": [position]}` | account → `Proposal` |
| `POST /v0/me/proposals/:id/withdraw` | the assistant that made it |

**Proposal**: `{id, created_at, via, who, status, note, source, changes, same_name}`. Each change is one of a suggestion (§19) with its own `status` (`open`, `approved`, `declined`) and `needs`: the changes that name the new things it is about. `same_name` lists, by the key of a new thing, entries that have its name already.

- **Nothing in a proposal is a fact.** It lives in the layer `user/<id>/proposals`, under row-level security, so only that person reads it, whoever its facts would be for. This is not the queue of §19, which stewards read: an assistant may have seen things its person would not tell them. An assistant reads only what it proposed itself.
- **Only the person approves.** An assistant and an app key get a 403, also from inside `/mcp`. What is approved is written as the person's own change by the code of §19 or §21, with every check made again. So with `suggest` only, what is for everyone goes on to a steward. History, and the suggestion a steward sees, keep the assistant's name in `via`.
- **Some of it.** Approving a change also approves what it `needs`. Declining a new thing also declines what is about it. The rest stays open, and a new thing approved earlier is the same entry later. Where it went to a steward, what is about it waits until they accept it (409).
- A proposal is checked in full when it is made (the write is run and rolled back), so nobody is asked about something that cannot be written. It is refused when the graph says all of it already, or does not say what it would take back. What a change to a link leaves out (its dates, its details) stays as it is.
- Something new with the website or handle of an entry that is here is that entry, both when it is proposed and when it is approved.
- One decision at a time: a second click or another tab gets a 409. An account can have 100 open. Taking an entry down (§20) deletes the proposals about it.

## 50. Starter templates (migration 0051)

A server set up with `./rebox up` has no vocabulary until its owner picks a template. `GET /v0/server` then carries `needs_template: true`.

| Method + path | Effect |
| --- | --- |
| `GET /v0/templates` | `[{id, name, description, kinds, extends?, access, writes, sample}]`; `sample` counts the sample entries |
| `POST /v0/admin/template {"id", "sample?"}` | owner: adds the template's kinds and predicates, and its sample entries when `sample` is true → `{sample_facts}` |
| `DELETE /v0/admin/sample` | owner: → `{removed, kept}` |

- A template is `db/templates/<id>.sql` plus an entry in `apps/api/src/templates/`. The SQL only adds: on a predicate the graph already has it adds subject kinds, and to a list of options the ones that are missing, and changes nothing else. A change to an existing predicate needs a migration.
- A template that `extends` another adds that one first, and so on down; `venture` is `people` plus funds and rounds, and `market` is `venture` plus products, valuations and what a company is.
- The first template also sets `writes`, and `access` when no owner has chosen it yet (`/setup` asks). When the graph is then members-only, `people`, `venture` and `market` also give Team the CRM template `deal-flow` (§21), so the sidebar starts with **Deals**. A later template leaves all of this alone.
- In the explorer, `/start` offers the templates. An owner lands there from `/setup` and from the home page while `needs_template` is set.
- Table `template` lists the templates in use. An upgrade runs their SQL again, so new predicates arrive without a migration.
- Sample entries live in `public/sample`, written by `sample-connector-000000` with trust 0.1. Removing the sample deletes them, except an entry that anyone has written about in another layer, private ones included: that one stays with its sample facts and counts as `kept`.

## 51. Health and alerts (migration 0052)

`GET /health` answers 200 while the API reaches its database and 503 otherwise, without a token. Point an outside monitor at it: a server that is down cannot say so itself.

| Method + path | Effect |
| --- | --- |
| `GET /v0/admin/health` | owner: `{ok, version, problems: [{id, message}], last_backup: {at, file, bytes}, disk: {free, total}, alerts}` |
| `POST /v0/admin/health/test` | owner: sends a test message to `REBOX_ALERT_URL`; 409 when it is not set or does not answer |

- Problems: 50 refused sign-ins or requests in an hour (§53); the last backup failed, or none for `REBOX_BACKUP_MAX_AGE_HOURS` (unset = nobody makes backups here); a bot of `REBOX_SOURCES` whose newest job used up its retries; bots that have picked up nothing for 6 hours; less than 2 GB of free disk.
- The API checks every 5 minutes and writes each new problem to its log. With `REBOX_ALERT_URL` it also posts `{"text"}` there, once when a problem starts and once when it is over. Table `problem` holds what was told, so restarts and a second API instance do not repeat it. A message that did not arrive is tried again at the next check.

## 52. Request limits

In production every caller has a budget a minute. It refills evenly, so a short burst is fine. Over it, the answer is 429 `{error: "rate_limited", message, retry_after}` with a `Retry-After` header, in seconds.

| What | Visitor, by address | Account or external bot |
| --- | --- | --- |
| `GET /v0/search`, `GET /v0/me/monitors…`, `POST /v0/{query,match,graph,resolve,evidence,shared-list,views/run,questions/draft}`, `POST /mcp`, `POST /mcp/me` | 120 | 300 |
| any other call under `/v0` that is not a GET | 60 | 300 |
| `/v0/auth/*`, `/v0/setup` | 30 | 30, by address |

- Other reads are not limited, and neither are the admin and ingest tokens.
- An IPv6 /64 counts as one address. Behind a proxy, set `REBOX_TRUST_PROXY=true` and the API takes the last address in `X-Forwarded-For`; without it, everyone behind the proxy shares one budget. `./rebox up --domain` and the AWS stack set it.
- Budgets live in the memory of each API process. Several processes allow that many times more. `REBOX_RATE_LIMITS=off` turns them off, and `REBOX_ENV=dev` has none.

## 53. The security log (migration 0053)

Table `security_log` holds who got in, who was refused, and who changed people, settings and bots, deleted Team data or downloaded it. The API's database role can add to it and read it, not change or delete it. A change and its event are saved in one transaction.

| Method + path | Effect |
| --- | --- |
| `GET /v0/admin/log?action=&actor=&since=&until=&before=&limit=` | owner: `{events: [{id, at, action, actor: {id, name}, target: {id, name}, address, request_id, detail}], next}`, newest first; `next` goes in `before`; `action` takes several with commas |
| `GET /v0/admin/log.csv` | owner: all of it, or what `action`, `actor`, `since` and `until` leave, oldest first |

- `actor` is an account, a bot, or `admin` or `ingest` for the shared tokens; null when nobody was signed in. `address` is where the request came from (§52 on proxies).
- The actions are listed in `apps/api/src/audit.ts`. In `detail`, `{field: [before, after]}` is a change. Tokens, links, the values in a bot's config and the names of entries are never in it, so a takedown (§20) leaves nothing here.
- Refusals: the first of a kind from one address is written at once, the rest of that minute as one row with `times`. 50 in an hour are a problem (§51), so they reach `REBOX_ALERT_URL`.
- Edits of the graph have their own history (§19), and so has the CRM (§21). What people do in their own space is not logged.
- Each event is also a line on standard output, `{"msg": "security", ...}`, for a log collector that this server cannot change. Every request there has `actor` and `address`.
- Events are deleted after `REBOX_LOG_DAYS` (400; 90 to 3650).
- A new route that changes something writes an event, or `apps/api/test/audit.test.ts` says where else its history is kept.
