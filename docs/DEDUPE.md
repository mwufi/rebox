# Dedupe pass

The resolver matches incoming facts to existing entities by hard keys (CONTRACTS §8), but a key can
arrive *after* an entity was minted: an article mints "Figma" by name, Wikidata later mints "Figma,
Inc." by QID with `domain: figma.com`, and a third source adds `figma.com` to the first one. The bio
parser (`public/x_ai`) also mints companies it only knows by name ("SWE at Google") once per batch.
`rebox-worker dedupe` cleans this up: it merges what is clearly the same thing and queues what is
only likely the same thing for a human.

It never writes graph tables itself. Every merge is `POST /v0/admin/merge {from, into}` with the
admin token, so `merge_log` and the change feed (`change` op `merge`) are written by the one place
that owns merges, and every merge can be undone with `POST /v0/admin/split`. Review items go to
`review_item` with `kind = 'possible_duplicate'` and show up in `GET /v0/review`.

## What is merged automatically, what is reviewed

The pass reads as `rebox_app` with all public layers visible and follows `merged_into` chains (an
entity counts with everything already merged into it). Three phases, in order:

| phase | finds | decision |
| --- | --- | --- |
| **1. shared key** | entities of the same kind sharing a value of `wikidata`, `domain`, `github`, `x_handle`, `x_id`, `linkedin`, `hn_user`, `open_library`, `isbn` or `cosign_id` (groups that share members are unioned) | **merge**, unless two members have *conflicting strong keys* or are only *chained* → **review** |
| **2. name-only companies** | companies with no `wikidata/domain/github/x_handle/x_id/hn_user/website/url` claim at all, by folded name | **mention-only** ones (every claim in a parser layer): one keyed company with that name and it is a *safe target* → **merge** into it; one but not safe → **review** (`name_only_unsafe_target`); several → **review** (no merge); none → **merge** the mention-only ones into the one with most claims, if the name is distinctive (two words or 6+ characters), else leave them alone. **Structured** ones (any claim from another layer): one safe keyed match → **review** the pair (`name_only_structured`), else leave alone |
| **3. name + neighbor** | same kind, the same or (people) a similar name, and an edge (either direction) to the same entity or (people) the same website | always **review**, reason `name+neighbor` |

**Conflicting strong keys** (phase 1): two members with different values of `wikidata`, `cosign_id`
or `x_id` (any kind), or of `github` or `x_handle` (people). Several `domain`s or X handles on one company are
normal and do not block a merge. Two "Figma" entities with different QIDs are reviewed, not merged.

**Chains** (phase 1): A shares a domain with B, and B a login with C. C is merged into A only if it
also has a name in common with the others; one record that mixes up two people would otherwise join
them for good. The rest of the group, and any group of more than 25, goes to review (stat
`chain_review`) and stays apart until somebody decides.

**Values that identify nobody** (phase 1) do not count (stat `skipped_shared_value`): those of
CONTRACTS §4, a value more than 5 entities carry unless they share a name too, and an X handle that
two different X accounts have had.

**Target** of a merge: the member with a `wikidata` claim, else the one with most claims, tie → the
oldest `created_at`. Phase 2 merges name-only companies into the keyed one; without one, into the
name-only company with most claims (tie: oldest).

**Mention-only** (phase 2): a name-only company is merged only when every claim about it (and
about what is merged into it) is in a parser layer, `layer_id like 'public/%\_ai'`
(`public/x_ai`, `public/exa_ai`, `public/github_ai`): it exists only because a bio or an article
mentioned the name ("SWE at Ditto"). A name-only company with a claim from any other layer was
sourced separately: Hacker News' "Ditto" (YC W20, `yc_batch` + `launched`, no domain) is not the
same company as ditto.ai, and HN's "Homebase" (W21, rent-to-own in Southeast Asia) is not
joinhomebase.com. Such a *structured* name-only company is never merged by name:

- exactly one keyed company has the name and it is a safe target → a `possible_duplicate` review
  of the pair, reason `name_only_structured: ...` (stat `name_only_structured`); merging it from
  the review page resolves the item;
- otherwise (no keyed match, several, or one that is not safe) → left alone, no review item
  (stat `name_only_structured_left`; the dry run lists them).

Mention-only companies with no keyed match converge only among themselves; a structured one of
the same name is neither their target nor merged into them.

**Safe target** (phase 2): a keyed company only absorbs name-only companies when something says it
is *the* company of that name, not just an X account that happens to be called "Capital" or "Base":

- it has a `wikidata` claim; or
- one of its `domain`s has a registrable label equal to the name without spaces or punctuation
  (`google.com` for "google", `scaleai.com` for "scale ai"; the label before the last dot, or before
  the last two for two-part suffixes such as `co.uk` / `com.au`); or
- at least 5 distinct entities point at it with a non-`follows` edge (worked_at, founded, ...).

Otherwise the keyed company and the name-only ones go to review with reason
`name_only_unsafe_target` (stat `name_only_unsafe`). Name-only companies with **no** keyed match
converge only on a distinctive name (two words or 6+ characters: "palantir", "lux capital"); short
ones ("ramp", "meta", "base") are left alone without a review item (stat
`name_only_skipped_short`; the dry run lists them).

**Folded name** (phases 2 and 3): companies use `names.fold_name` (CONTRACTS §3, the same folding as
the resolver's company name pass: NFKC, casefold, accents stripped, one trailing `(...)`, trailing
punctuation, a leading `the `, legal suffixes such as `inc`, `llc`, `ltd`, `corp`, `gmbh`, `plc`,
`pbc`); other kinds are lowercased, trimmed, accents stripped, whitespace collapsed and a trailing
`(...)` dropped. Exact equality only, never trigram similarity. A
name-only company is matched by its main names: the one most of its name claims use, plus any other
used by at least a third of them (a stray second name such as "Glass" on "Ramp" does not chain two
companies together). Folded names shorter than two characters are ignored.

**Score** (phase 3): two John Smiths at a company of 1,000 are probably two people, two Ottilie Quarns
one. `evidence.score` (0 to 1) weighs what a pair shares against coincidence: how many entities
have the name, and how many are next to the thing they share. Below 0.4 nobody is asked; a neighbor
of more than 5,000 entities says nothing. Similar names ("Jon Smith" / "Jonathan Smith", "Bob" /
"Robert", an initial) count half, and only next to something with at most 50 entities.

**Never automatic:**
- people are never merged by name (phase 2 is companies only);
- phase 3 never merges;
- for people, a shared `place` (half of them are `based_in` San Francisco) and `follows` edges are not
  shared neighbors; for companies a shared city counts (two "OpenAI"s in San Francisco are worth a
  look);
- a group in which an admin **split** two members (`merge_log` op `split`), or that contains two
  members of a **dismissed** `possible_duplicate` item, is reviewed instead of merged. Undo sticks.

A merge of exactly the two entities of an open `ambiguous_match` or `possible_duplicate` item passes
the item's `review_id`, so the API marks it `merged` (stat `reviews_resolved`).

Review items are not reopened: an open or dismissed `possible_duplicate` item for the same set of
entities (sorted ids) suppresses a new one, also within one run. A second run therefore finds nothing
new to merge or review.

## Run it

Dry run first. It prints every group, the decision and the target, and writes nothing (no merge,
review item, worker or run):

```sh
docker compose exec worker rebox-worker dedupe --dry-run
```

A real run needs the admin token in the worker's environment; the compose worker service has it
(`ADMIN_TOKEN` from `.env`):

```sh
docker compose exec worker rebox-worker dedupe --dry-run   # look first
docker compose exec worker rebox-worker dedupe
```

Options: `--kinds company,person` (default; other kinds use the `wikidata`/`x_id` conflict rule),
`--limit N` (act on at most N groups, merges or new reviews; the rest wait for the next run),
`--json` (the whole report as JSON instead of one line per group).

Outside compose, from `apps/worker`:
`DATABASE_URL=<app-role URL> API_URL=... INGEST_TOKEN=... ADMIN_TOKEN=... uv run rebox-worker dedupe`.

Each real run is recorded as worker `dedupe-enricher-<6 digits>` (kind `enricher`, source `dedupe`)
in a run of kind `enrich`, with stats:

| stat | meaning |
| --- | --- |
| `groups` | phase-1 groups (after union) |
| `skipped_shared_value` | phase-1 values that identify nobody |
| `chain_review` | phase-1 groups of which a part went to review |
| `auto_merged` | entities merged away in phase 1 |
| `skipped_conflict` | phase-1 groups reviewed instead of merged (conflict, split or dismissal) |
| `name_only_merged` / `name_only_groups` | phase 2 merges / decisions |
| `name_only_unsafe` | phase 2 matches refused because the one keyed company is not a safe target (reviewed) |
| `name_only_skipped_short` | phase 2 groups without a keyed match left alone (name too short) |
| `name_only_structured` | structured name-only companies reviewed against their one safe keyed match (`name_only_structured`) |
| `name_only_structured_left` | structured name-only companies left alone (no safe keyed match, or several) |
| `reviews_resolved` | open review items resolved by a merge of exactly their pair |
| `name_neighbor_groups` | phase-3 groups |
| `review_opened` / `review_existing` | new review items / ones already open or dismissed |
| `merge_errors` | merges the admin API refused (e.g. merged concurrently); the run carries on |
| `deferred` | groups left for the next run by `--limit` |

## Undo a merge

```sh
curl -X POST "$API_URL/v0/admin/split" -H "Authorization: Bearer $ADMIN_TOKEN" \
     -H 'Content-Type: application/json' -d '{"id": "<the merged-away entity id>"}'
```

The entity is un-merged, the split is logged in `merge_log` and the change feed, and later dedupe runs
open a review item for the pair instead of merging it again. To find what a run merged:
`select from_id, into_id, at from merge_log where op = 'merge' and actor = 'admin' order by at` (the
run's start and end times are in `run`). Dismiss a review item with
`POST /v0/admin/review/:id/dismiss`; merge one with `POST /v0/admin/merge {from, into, review_id}`.

## Accounts queued by handle (x_spider `lookup` phase)

`rebox-worker coverage --enqueue` queues missing X accounts as frontier rows keyed `@<handle>`
(`source = 'x_spider'`). The X spider's first phase, `lookup`, resolves them in batches of up to 100
(`GET /2/users/by`, highest score first): each account found becomes an ordinary `x_user` record and
a frontier row keyed by its user id (depth 0, `discovered_by` carried over), and the `@` row becomes
`fetched` (payload gains `x_id`) or `failed` with `payload.lookup_error` (`not found: ...`,
`suspended: ...`, `invalid: ...`). It is charged against the same spend guard as every user read
(`X_TOTAL_BUDGET_USD`, `X_MAX_USER_READS_PER_RUN`) and stops cleanly at the budget; rows it could
not afford stay `new` for the next run. `X_SPIDER_PHASES=lookup` runs only the lookups (no seed or
following calls); the default phases are `lookup,following,posts,expansion`.

## Size

On 1 million people with 1.2 million jobs and 10 million follows, a dry run of all three phases takes
about 40 s and 90 MB, and with 20,000 duplicates planted 80 s and 170 MB. Phase 3 reads the edges in order through a server-side cursor; it used to load
every person (2.7 GB).
