# The Rebox protocol

How a program on any machine keeps a Rebox server up to date, and how a screen follows along live. It is plain HTTPS and JSON. Everything here sits on the claims, layers and change feed of [CONTRACTS.md](CONTRACTS.md); a program that needs more control can use those directly.

A client does four things:

1. **Connect** with an app key.
2. **Declare** the kinds of entry, fields and links it writes.
3. **Sync** its entries, for its person alone or for the team too.
4. **Follow** what changes, if it wants to.

```bash
export REBOX_URL=https://graph.example.org REBOX_KEY=rbxc_…
curl -s $REBOX_URL/v0/sync -H "Authorization: Bearer $REBOX_KEY" -H 'content-type: application/json' -d '{
  "source": "sessions", "visibility": "me",
  "entries": [
    { "kind": "project", "key": "/code/rebox", "fields": { "name": "Rebox" } },
    { "kind": "session", "key": "claude:5f2c", "fields": { "name": "Fix the export", "session_started_at": "2026-12-26T01:32:00Z" },
      "links": { "worked_on": [{ "kind": "project", "key": "/code/rebox" }] } }
  ] }'
```

## 1. Connect: app keys

An app key (`rbxc_<id>_<32 hex>`, a Bearer token) lets one program act for one account, and do less than the account can.

| Method + path | Effect |
| --- | --- |
| `GET /v0/me/apps` | account: `[{id, name, source, team, reads, edits, created_at, last_used_at}]` |
| `POST /v0/me/apps {"name", "source?", "team?", "reads?", "edits?"}` | account: → `201 {…, key}`. The key is shown once; the server keeps its sha256. At most 50 |
| `DELETE /v0/me/apps/:id` | account: ends the key at once |

- `source` is the only place the key can write: `user/<account>/<source>`, and `firm/<source>` when `team` is true. Without a `source` it writes nothing of its own. `crm`, `lists`, `graphs` and `people` are taken.
- `team` (default false) needs an editor, now and at every write.
- `reads`: `own` (the default: what everyone sees, plus what this source wrote), `team` (the Team space too) or `me` (all the account sees).
- `edits`: what the key does to the public graph (CONTRACTS §19). `none` (the default), `suggest` (it proposes changes, and a steward decides, whoever its account is) or `publish` (its changes count at once). It never does more than its account may, now and at every write.
- A key opens only: `GET /v0/server`, `/v0/stats`, `/v0/predicates`, `/v0/search`, `/v0/entities…`, `/v0/changes`, `/v0/live`, `/v0/views…`; `POST /v0/query`, `/v0/match`, `/v0/graph`, `/v0/resolve`, `/v0/evidence`, `/v0/views/run`; and `POST /v0/vocabulary`, `/v0/sync`, `/v0/me/claims`, `/v0/me/forget`. One with `edits` also opens `POST /v0/edits`, `GET /v0/suggestions` and `/v0/suggestions/:id` (its account's own) and `POST /v0/suggestions/:id/withdraw`. Anything else is a 403, whatever the account's role. It cannot make another key.
- The account's role is read on every request. Whatever ends the rest of an account's access ends its app keys.
- `GET /v0/server` says who it is: `you.id`, `you.graph_role`, `you.local_ids`, `you.team_ids`, and `you.app` (`{id, name, source, team, reads, edits}`); `you.can.suggest` and `you.can.publish` say what the key may do.
- An account's own token (`rbxu_…`) and a browser session work on all of these routes too.

## 2. Declare: the vocabulary

`POST /v0/vocabulary` makes sure the server knows the words a client uses. Send it at every start.

```json
{ "kinds": [{ "id": "session", "one": "Session", "many": "Sessions" }],
  "predicates": [
    { "id": "session_started_at", "subject_kinds": ["session"], "cardinality": "one", "meta": { "label": "Started", "value_type": "date" } },
    { "id": "worked_on", "subject_kinds": ["session"], "object_kind": "project", "cardinality": "many", "meta": { "label": "Worked on", "inverse": "Sessions" } } ] }
```
→ `{"added": {"kinds": ["session"], "predicates": ["worked_on"]}}`

- A predicate has the shape of `POST /v0/admin/predicates` (CONTRACTS §7). Set `meta.filterable` on what people should be able to filter by. `meta.private` keeps a predicate out of public layers, and also out of the explorer's tables and forms, so leave it out for anything people want to look at.
- It only adds. What the server has stays as it is, labels included; a kind that an existing predicate does not cover yet is added to it. A new kind gets `name`, `description`, `website`, `avatar` and `related_to`.
- When nothing is missing, any account or app key gets 200. When something is, the account must be a steward or an owner; otherwise 403 with `missing: {kinds, predicates}`, so a client can say what to ask for.
- 409 `conflict` when a predicate exists with another shape: link or field, `object_kind`, `cardinality` or `value_type`. Prefix what is particular to you (`session_started_at`).
- 409 `needs_template` on a server whose owner has not picked a template yet.
- Kinds are `[a-z]+`. The vocabulary itself, names of kinds and fields, can be read by everyone who can read the graph.

## 3. Sync: write entries

`POST /v0/sync` states what your entries look like now. The server makes the ids, compares, and changes only what differs. Sending the same again does nothing, so a client may resend after any failure.

```json
{ "source": "sessions",
  "visibility": "me",
  "entries": [
    { "kind": "session", "key": "claude:5f2c",
      "fields": { "name": "Fix the export", "session_model": "opus", "session_branch": null },
      "links": { "worked_on": [{ "kind": "project", "key": "/code/rebox", "props": {} }] } }
  ],
  "remove": [{ "kind": "session", "key": "claude:old" }] }
```
→ `{"entries": [{"kind", "key", "id"}], "written": 5, "deleted": 1}`

- **`visibility`** is `me` (only the account) or `team` (every editor, steward and owner). It holds for the whole request, and has to be said.
- **`key`** is your name for the entry, 1 to 500 characters, stable for ever. Source, kind and key make the id. In `me` the id is the account's own; in `team` it is the same for everyone, so two people who sync the same repo under one key write about one entry. Pick keys that are the same on every machine where that is what you want (a repo's address), and different where it is not.
- **`fields`** are attributes. A field you leave out stays as it is (except when the entry moves to the team, below); `null` clears it; for a field with `cardinality: many`, an array is the whole set. A new entry needs a `name`.
- **`links`** are edges from this entry. For each predicate you name, the list is the whole set of your links; `[]` clears it. A link has `kind` and `key` (yours), or `id` (any entry you can see), and optionally `props`, `from` and `to`, dates between which it held.
- A link by `key` has to name an entry of the same request or one sent before: 400 otherwise. From `me` it finds your own entry first and then the team's. From `team` it finds only the team's, since a team fact may not point at something only you can see.
- **Changing who sees an entry**: send it with the other `visibility`. In the same transaction the server deletes what you wrote about it in the old place, so an entry moved from `team` to `me` is gone for the team unless somebody else syncs it too. It has a new id. On the way to the team only what the request says goes along, so send the whole entry, name included: a field you leave out is deleted rather than shared. On the way to `me` what you leave out is kept. Links to it from your own entries in `me` move along when it goes to the team; links from your team entries to an entry that becomes yours alone are deleted. Sync keeps no history, so nothing of what the team saw stays behind on the server.
- **`remove`** deletes what you wrote about those entries in that `visibility`, and your links to them. The entry goes when nobody else says anything about it. Removing what is not there does nothing. To make something private again, send it with `me` rather than remove it first: one request does both, and your links to it survive.
- What you write replaces only what *you* wrote through sync. Teammates' facts, and edits made by hand in the explorer, stay. Where two people give one field different values, the newest shows.
- Something that was taken down on request (CONTRACTS §20) is left out of `team` without an error.
- A text or other value has at most 2,500 bytes.
- At most 500 entries and removals, 2,000 facts (each value, link and cleared field is one) and 2 MB a request. All of it is saved or none. 400 `validation` has `details: [{index, message}]`, `index` being the position in `entries`.
- Requests for one source are applied one at a time; others wait their turn.

**Doing it yourself.** `POST /v0/me/claims` and `/v0/me/forget` (CONTRACTS §16) take raw claims into the same two layers, up to 1,000 a request, 256 KB. Use one or the other for a source: sync does not see claims you wrote by hand.

## 4. Follow: live changes

`GET /v0/live?after=<cursor>` is a stream of server-sent events. It carries what the caller may see, from every way of writing: sync, claims, bots, edits in the explorer, merges.

```
event: ready
data: {"cursor":"81234.5512"}

id: 81240.5519
event: changes
data: {"changes":[{"op":"insert","layer_id":"user/zen/sessions","subject":"local:session:…","predicate":"worked_on","object_id":"local:project:…","at":"…"}],"cursor":"81240.5519"}
```

- Without `after` it starts now. To go on after a break, send the last cursor, as `after` or as `Last-Event-ID`. Nothing is skipped and nothing comes twice. Cursors are opaque.
- `op` is `insert`, `update`, `delete`, `merge` or `split`. An event says *what* changed, not the new value: read the entry, or run the query again. One event has up to 500 changes; put them together for a moment before reading again. Changes arrive about a second after they are saved.
- `: ping` comes every 15 seconds. No byte for 40 seconds means the connection is gone.
- `event: reset` means the cursor is from another database: read everything again and go on from its `cursor`.
- `event: bye` means the server is closing the stream (`{"reason": "signed_out" | "restart"}`). Access is checked again while the stream is open, so losing a role or a key takes effect within seconds.
- A browser's `EventSource` cannot send a token. Use `fetch` and read the body, as `apps/web/src/lib/live.ts` does. Being connected does not count as using a session (`REBOX_IDLE_MINUTES`).
- 20 streams for an account, 10 for an address without one; 429 past that.
- Without streaming, `GET /v0/changes?after=<seq>` still answers in pages. It can miss a change that was saved out of order; the stream cannot.

## 5. Copy: what a public graph says

A server that keeps a copy of a public graph (CONTRACTS §28) reads it here. Anyone may, without a key. A graph for its members only answers 403.

**A graph hands out only what it says itself.** What it has copied from graphs that it follows is left out; to have that too, follow those graphs. Otherwise two graphs that follow each other would keep a fact alive between them after the one that said it took it back.

- `GET /v0/copy?after=<id>&limit=<1-200>` → `{"entries": [Entry], "next": id | null}`: every entry the graph itself speaks of, in the order of ids compared byte by byte. A page can hold fewer than `limit` when its entries have much to say; only `next: null` is the end.
- `POST /v0/copy {"ids": [up to 200]}` → `{"entries": [Entry], "gone": [id], "rest": [id]}`: these entries as they are now. `gone` are not on the public graph (any more), or it says nothing itself about them (any more); `rest` did not fit, so ask for them again.

```json
{ "id": "rbx:person:ana", "facts": [
  { "predicate": "name", "value": "Ana Lopez", "evidence": [{ "url": "https://example.org/ana" }] },
  { "predicate": "worked_at", "object": "rbx:company:acme", "value": { "title": "CEO" }, "from": "2020-01-01T00:00:00.000Z" } ] }
```

- `facts` is what the graph says after weighing its sources: one answer for each fact, with up to three pieces of evidence. Facts are listed with the entry they start from, never with the one a link points at.
- An entry that a link leads to is there even when the graph says nothing else about it. One that the graph has no name for itself has `known_as`: `[{"predicate", "value", "graph"}]`, the name and identities (such as `domain`) that it was copied with, and the id of the server they came from. Use them to recognise the entry and as its name while you have no other. Do not hand them on, and leave out the ones whose `graph` is yours.
- An entry merged into another has `merged_into` and no facts; the other has them all. `object` can name an entry that has been merged since.
- Only what everyone sees is in it, whoever asks.
- To keep a copy: take a cursor from `GET /v0/live`, read all the pages, then go on from that cursor and ask again for the `subject` and the `object_id` of every change, and for the entry that one of them turns out to be `merged_into`. Replace what you hold about an entry with the answer. After `reset`, read all the pages again.
- `copy` in `GET /v0/server` is the format: 2 is the one described here, and a server that does not say has the one before, which also passed on what it had copied. When the number changes, read all the pages again: no change tells about what is left out now.

## Limits and errors

- Accounts and app keys: 300 writes a minute and 300 searches a minute, each app key on its own; without an account 60 and 120 for an address. `/v0/copy` counts as a search. Over it: 429 with `Retry-After` in seconds. A first load of thousands of entries fits in a few dozen requests; send them one after another.
- Errors are `{"error", "message"}`. Retry 429 after the time it says, and 5xx and broken connections with a growing pause. Do not retry any other 4xx unchanged.
- A member keeps at most 20 layers and 50,000 facts of their own (CONTRACTS §16); past that a write is a 409.
- Session logs, mail and the like hold secrets. Send titles, times and names; leave contents on the machine they came from.
