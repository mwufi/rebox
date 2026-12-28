# Explore the graph

Open **Explore**. Pick a search, select a result, and follow the facts behind it. **Query** shows the JSON the page sent. Edit it, run it, or copy it into an application. A saved view reruns the question when you open it. A list keeps the entries you picked.

## Workflows

**Sourcing founders.** In Discover → Founders, choose a former employer, enter `engineer` and set a founding year. The employer, role and past status must all belong to one period. The founding date may come from the company if the link has no start. Open a result to see both sources. Add a prospect to your pipeline or select several people to save together.

**Sharing investors.** In Discover → Investors, choose a stage and optionally a company. You can show people, firms or funds. For a direct investment with no funding round, choose Direct investments. Select rows, save them to a list, then open **Lists → Share**. Review the title and entries before creating a link. Only public entries on this graph qualify. A private graph requires membership. A snapshot keeps the approved membership until you update or revoke it. Names reflect the current public record. Private facts, notes and filters stay out of the snapshot.

**Exploring literature.** In Discover → Works by theme, choose Isolation. Compare the authors, then open a work and choose **Find similar**. In the sample, *The Raven* and *Frankenstein* connect through Isolation. Use Works by author to start on the other side. The Authors and books template includes `composed`, `collected_in`, `explores` and `related_idea`. Themes are interpretive claims and can carry their own sources.

## Edits by telling an assistant

Tell an assistant what changed: "Sarah left Stripe in May and started a company called Tern". If it is connected under **Settings → Assistants** and allowed to suggest changes, it looks up the entries and proposes the changes as one set. Nothing changes yet. Open **Review → From assistants**, clear the lines that are wrong and approve the rest. You see who each set would be visible to, and what the graph says now. **Undo** takes back what you published or added for your team, and the history of an entry says which assistant helped.

## Views from questions

Next to **Views** in the sidebar, choose **+** and write down what you want to know. Copy it to an assistant that is connected under **Settings → Assistants** and allowed to make views, or just ask it: "show me views for these questions". It makes one page with a block for each question: a number, table, board, timeline, chart or graph. The page stays up to date as the graph changes.

Ask for changes the same way, or change a block by hand from its menu. The last change can be undone. A view is only yours until you share it with the team, and everyone who opens it is answered with what they may see. Programs use the same calls ([CONTRACTS.md §27](CONTRACTS.md)).

## Reusable questions

A question can be written once with places left open, such as "Which backers do two startups share?", and filled in by whoever asks. [TEMPLATES.md](TEMPLATES.md) describes the file that holds such questions and the words they need.

- **Add them.** A steward opens **Settings → Questions → Add questions** and chooses or pastes a file. The next screen lists what it would add or change, or what is wrong with it. Nothing changes until **Add to this graph**.
- **Ask them.** **Explore → Questions** lists what is installed. Fill in a question and the answer follows, with **Query**, the facts behind each row and **Save view**, as for any other search.
- **Ask in your own words.** Type a sentence above the list, such as "Founders who used to work at Halyard Data", and choose **Draft question**. Rebox shows the question it understood, how it read each name, and the query. Correct it, then choose **Ask this** or **Cancel**. Nothing is asked before that. It knows a few kinds of question so far, and says so when it does not understand one ([TEMPLATES.md](TEMPLATES.md), "In ordinary words").
- **On a page.** A question with a `profile` is also asked on the page of each entry it is about. It replaces the built-in section that asks the same. The section names each default it uses, such as "From: 2015"; **See all** opens the question to change them. When the file itself sets conditions or dates, the section also shows the question's full `title`, so say them there.

A saved view holds the whole question, so later changes to the file never alter it. It opens under Custom query, without the inputs. A copied address names the question and its revision instead: when the question has changed since, Explore says so before asking it.

## Six questions

The examples use sample IDs from the People and Authors and books templates. For another graph, get its vocabulary from `GET /v0/predicates` and look up IDs with `GET /v0/search?q=…`. Send any of these JSON blocks to `POST /v0/graph` with `Content-Type: application/json`. Use the same authorization and lens as for a profile. An MCP client can pass the same body to `explore_graph` in its `question` argument.

### 1. What do two entries have in common?

```json
{"op":"shared","from":"rbx:person:sample-odile-fernsby","to":"rbx:person:sample-tomas-reyes-oduya","predicates":["worked_at","founded"]}
```

This returns Halyard Data and Quillwork, with two facts per connection. To find mutual acquaintances, use `"predicates":["knows"],"kinds":["person"]`. Set `dir` to `out` or `in` to restrict traversal. Both directions are included by default.

### 2. Who worked together in 2018?

```json
{"op":"overlap","predicate":"worked_at","via":"rbx:company:sample-halyard-data","during":{"from":"2018-01-01","to":"2018-12-31"}}
```

Each row contains two entries, both links and the intersection of their dates clipped to the requested range. Add `from` to compare one person with their peers. Omit `via` to follow all that person's employers. Unknown dates are counted separately. With only an end date, the link can establish that instant alone. An open period runs through the query time. A former role without an end establishes only its known start, if any.

### 3. How are two entries connected?

```json
{"op":"path","from":"rbx:poem:sample-the-raven","to":"rbx:book:sample-frankenstein","predicates":["explores"],"depth":4}
```

The shortest visible route within the search limits keeps the original direction of each fact. In this case, both works point to the same theme. For a founder, use your entry ID and the founder's ID. Restrict predicates to relationships you trust for introductions. A path shows a connection. It cannot establish willingness to introduce you.

### 4. Who has a similar background?

```json
{"op":"similar","from":"rbx:person:sample-odile-fernsby","predicates":["worked_at","founded"]}
```

Each distinct combination of relationship, direction and neighbor counts once. The score is the size of the intersection divided by the size of the union. A return to the same company never doubles the score. Results default to the starting kind. To compare books and poems, pass `"kinds":["book","poem"]` and `"predicates":["explores"]`.

### 5. Which former engineers founded companies recently?

```json
{
  "op":"discover","find":"person",
  "where":[
    {"edge":{"predicate":"worked_at","to":"rbx:company:sample-halyard-data","past":true,"property":{"name":"title","contains":"engineer"}}},
    {"edge":{"predicate":"founded","start_year":{"from":2022,"to":2024,"fallback":"founded_year"}}}
  ]
}
```

The sample returns Tomás and Kofi. Substitute the ID for Stripe and the years of interest in a real graph. The filters test two facts independently. A match means the person held a former role and founded in the selected years. It does not establish which happened first. Use `started` or `ended` for precise ranges. Supply `next` as `cursor` to continue a result set.

To follow multiple links, start with a single ID or filtered set. For example, the Funds and rounds template can find firms that backed a seed round themselves or through a fund.

```json
{
  "op":"discover","from":{"find":"round","where":[{"attr":{"predicate":"stage","eq":"Seed"}}]},
  "paths":[
    [{"dir":"in","predicates":["led","took_part_in"]}],
    [{"dir":"in","predicates":["led","took_part_in"]},{"dir":"out","predicates":["managed_by"]}]
  ],
  "kinds":["company"]
}
```

This form returns a single witness path per result. Use `include` for extra context, such as authors of works about a theme.

```json
{
  "op":"discover","from":"rbx:concept:sample-isolation",
  "paths":[[{"dir":"in","predicates":["explores"]}]],
  "include":[{"dir":"in","predicates":["wrote","composed"]}],
  "kinds":["book","poem"]
}
```

### 6. Who in my network left a job?

```json
{
  "op":"monitor",
  "network":{"from":"rbx:person:sample-odile-fernsby","predicates":["worked_at","founded"],"depth":2},
  "predicate":"worked_at","event":"ended","during":{"from":"2020-01-01"}
}
```

A network can also be `{"list":"local:list:…"}` or `{"ids":["…"]}`. The network excludes its starting entry. Use `started`, `ended` or `updated`. A missing date never produces a departure. Editing a job title alone never repeats a departure.

- `event_at` is when the change happened. `during` filters that date.
- `noticed_at` is the later of the event and the time Rebox first recorded that boundary, from any source you can see that still says so. A second source for the same date is not news. `since` is an exclusive cutoff on this value. For late reports about older events, choose **All dates**.
- The web app checks saved monitors while visible and shows counts in the sidebar. **Mark all read** saves the complete answer's `as_of` as the new cutoff. It is unavailable for partial answers. An API client can keep the same cutoff between polls. Monitors read currently visible links. Withdrawn facts disappear. There are no email or push notifications.
- To have the server watch a list while no browser is open, sign in and choose **Follow in inbox** under a monitor of a saved list, for changes that started or ended. It asks from which date on, and that date stays fixed. A monitor that is only saved is not followed.
- **Inbox** shows what the server found: when it happened, when Rebox learned of it, and the source. **Mark read** holds on every device. **Pause** keeps what was found, and changes recorded meanwhile show up after **Resume**. **Stop** forgets them. The inbox is private, so it is out of sight under Everyone and Team. Programs can use `/v0/me/monitors` ([CONTRACTS.md §29](CONTRACTS.md)).

## What the evidence means

Use **View sources** on an entry, or open the source beside a result. `POST /v0/evidence` takes the subject ID, predicate, object ID for a link, and the fact's value. A multi-valued field uses its value to distinguish independent facts. The response groups visible accounts by the same fact key.

| Verdict | Meaning |
| --- | --- |
| `selected` | The account shown for this viewer, by visibility, worker trust and recency |
| `supports` | Same value and validity dates |
| `differs` | Different details or dates for this fact; `difference` says which |
| `withdrawn` | A visible source took its account back, or a person removed the fact |

`difference` tells two cases apart, compared with the account shown. `conflicts` names the parts where both say something else, and the page says **Disagrees**. `gaps` names the parts only one of them states, such as an end date, and with gaps alone the page says **Missing detail**. A missing end date can mean that the period goes on or that nobody noted its end, so it is never called a disagreement. Neither says who is right. The profile shows the winning fact. When a bot withdraws, it takes back only its own statement: the fact stays as long as another source states it. When a person removes a fact, it is hidden for everyone who can see that removal, whatever the bots say, until a person sets it again. Use History for changes to a source over time.

`valid_from` and `valid_to` describe the world. `observed_at` describes the source observation when known. `recorded_at` is the first write of the claim, and `updated_at` is its latest change. An unchanged sync can advance `checked_at` without changing any fact. A changed input that no longer confirms the claim is marked `superseded`. Unavailable timestamps stay empty, and the page says **Not known**.

`refresh` says whether a later check can settle anything. It is null for an account that was withdrawn or replaced by a newer version of its source.

| `refresh.state` | Meaning |
| --- | --- |
| `scheduled` | The source reads this record again once its check is `REBOX_REFRESH_DAYS` old, on `due_at` |
| `due` | That day has passed. `next_run_at` is the source's next run, when it is still to come. A run takes a few old records at a time |
| `off` | The source can do it, and it is turned off, or the source no longer runs here |
| `none` | Nothing reads it again: a citation written by hand, or a person's statement |
| `unknown` | The source runs on its own schedule and promises nothing for each record |

`failed_at` and `failure` are there when the latest attempt failed and nothing has been checked since: `missing` (the page was not there), `limited` (the source refused more requests) or `unavailable` (no usable answer). A failed attempt never moves `checked_at`, and a missing page never ends a fact.

## Writing and resolving

- `POST /v0/resolve` accepts inputs like `{"kind":"person","keys":{"github":"alex-lab","x_handle":"@alex_v"}}`. Use `id` only for `matched`. Check candidates for `review`. A name alone suggests candidates. Shared addresses and heavily reused identifiers are ignored for automatic matches. An email in common does not join two people whose GitHub, LinkedIn, X or HN accounts differ. The worker holds ambiguous people and authors for review. A steward settles each one on the Review page, and the facts of that record are added. People held before migration 0170 appear there once their source is replayed.
- Use **Add another period** to record a return. With the writer API, give a new link a stable `value.episode`, for example `{"title":"Director","episode":"second-tenure"}`. Keep that key for corrections, corroboration from another source, and withdrawals. The original link can keep its empty key. A key can contain 1–100 letters, digits, periods, dashes, underscores or colons. Identical keys describe competing accounts of one period. Rebox does not infer that two different dates must be two different jobs.
- For an undated former role set `value.status` to `past`. Keep `valid_to` empty until there is a source for the date. Use ISO timestamps, UTC by default. A date-only upper bound includes the whole UTC day.

## Limits and operations

Graph results are bounded. `limit` defaults to 25 and can reach 100. Path depth can reach six. Network depth can reach two. A list or explicit network has a 500-entry limit. Traversal discovery starts from at most 100 filtered entries and follows at most four routes of four steps each. Each expansion uses at most 600 starting entries and 1,200 links from a busy entry per direction. Each request has a 12,000-link budget and up to 12 paged hub reads. When `truncated` is true, narrow the request before relying on absence, rankings or shortest paths. A `next` cursor instead indicates more pages of a filtered discovery.

To upgrade, back up the database and stop writers. Run `db/migrate.sh --templates` with the migration owner's `DATABASE_URL` from this checkout. Start the matching API, web assets and worker together. Migration 0090 repairs the old bio parser's exact observation-as-departure signature. Migration 0094 rebuilds the claim uniqueness index for repeated periods. Allow time and disk space for that index. Migration 0095 preserves distinct dated CEO terms from the Wikidata connector, including on graphs that already imported them. For older dates with no boundary history, the last write is the best available recording time. Existing graphs gain fields for their installed templates without sample entries.

Freshness follows enabled connector schedules. GitHub also revisits older profiles that fell out of search. `REBOX_REFRESH_DAYS` defaults to 30 and zero disables that extra pass. X and Wikidata already refresh their configured sets. Hacker News revisits the recent window. Rebox never fetches an arbitrary URL from a handwritten citation. See [source schedules](SOURCES.md) for coverage.
