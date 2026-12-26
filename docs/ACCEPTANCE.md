# Can an owner set up a graph without code?

**Yes.** Tested on 26 December 2026 by a reviewer who had written none of it, from the docs, the app and the API. Two empty servers got kinds, a link, a field, two questions and two page sections that Rebox had never seen. It took one JSON file each: no edit to the code, no restart, no migration.

The version judged is `3fdbabe` (main, PR 153). The first round was at `9cc8b875` (PR 146); its one gap worth fixing first is fixed in this version, and the round was repeated.

| Decision | Verdict |
| --- | --- |
| The milestone: a relationship, a question and a page section from data | **Go** |
| Upgrading a server to `3fdbabe` | **Go**, after a backup, with [the checklist](UPGRADE_REHEARSAL.md) |
| Publishing a release | **Ready for a decision.** All five of GitHub's checks finished and passed on `3fdbabe`. Publishing is a step of its own, with the checklist below |
| Watching a list with the browser closed | **Go.** One ended job gave one update, about a minute later, and only its owner could read it |
| Sharing a shortlist with the team (PR 147), questions in plain English (PR 150) | Not judged by hand. Their own tests pass |

Later commits are not covered. `apps/api/test/acceptance.test.ts` goes on checking the main claim on each of them, with new made-up words at every run.

## What to fix

Nothing here blocks the milestone. In the order they matter:

1. **A template cannot be removed.** There is no route, and a file with no questions is refused. A mistake can only be replaced by a file with the same `id` and at least one question. The questions stay in everybody's Explore until then.
2. **A merge to main cancels the checks still running on the commit before it** (`cancel-in-progress` in `ci.yml`). That happened to several merges on this day, so a release candidate can go unchecked without anybody noticing. Hold other merges until its checks finish, or stop cancelling on main.
3. **A page section tells a condition fixed in the file only through the author's title.** Filters with an input are listed with their values. A title that leaves a fixed condition out still hides it.
4. **A saved question reopens as a custom query**, without its inputs. The answer is the same. `docs/GRAPH.md` says so.
5. **The built-in searches are still code.** That is fine: installed questions do not need them.

Fixed since the first round:

- A page section applied the default of an input without showing it, so it could look like the whole answer (PR 153). The same case now says "Since: 2015 · Until: 2030 · Terrain: Meadow" above the list.
- One bot could hide what another still said (PR 145). None of the 39 trust scenarios is a known failure any more.

## Where a new owner got stuck

- `start_year` needs both `from` and `to`. The guide lists them as places for an input and does not say that one alone is refused. The preview named the exact place, so it took a minute.
- Nothing else. Paths in the error messages were right every time, and the preview said what would be added.

## What was tested

| Claim | Result |
| --- | --- |
| Words nobody had seen, on two Blank graphs | Installed, asked in Explore and answered on the page, on a wide screen and a phone. The second file had labels with quotes, `&` and `<b>`, and ids such as `via`, `input` and `list_kind` |
| Export, then import on the other graph | The same file came out again. Installing it twice changes nothing |
| Broken files | A cut-off file, another version and an unknown field are refused with the reason, before anything changes |
| All six kinds of question on the sample, `a1f39a3` against `3fdbabe` | The same 10 answers over HTTP and for an assistant. The browser shows as many rows wherever it prints a count |
| Old addresses and saved views, after `./rebox upgrade` | 8 old Explore addresses and 2 saved views give the same answers. The arrows of a path are now right. Nobody else sees the views |
| Founders | Idris Calloway, Kofi Almeida and Tomás Reyes-Oduya, each with the job and the founding that matched |
| Investors | Pebble Ventures and Saltmarsh Capital at Seed, each with the round and the fund |
| Books and poems | Five works about isolation, each with its author |
| Filters of a page section | Shown with their values, on a wide screen and a phone |
| A private job | Its owner gets 8 colleagues for Odile, a member and a visitor 7, with no trace of the eighth. Asking for its source is a 404 |
| A graph for members | A stranger gets 401 for the questions, the file, filling in and answers |
| An incomplete answer | Says so in Explore, on the page, over HTTP and to an assistant |

Measured in the first round. A company that 1,500 people worked at, through `POST /v0/graph`, the middle of 7 runs:

| Question | Rows | Partial | `a1f39a3` | `9cc8b875` |
| --- | ---: | --- | ---: | ---: |
| Similar | 25 | yes | 77 ms | 78 ms |
| Overlap | 25 | yes | 50 ms | 49 ms |
| Path | 1 | no | 6 ms | 6 ms |
| Monitor | 25 | yes | 73 ms | 79 ms |
| Discover | 100 | yes | 53 ms | 52 ms |

## Checks

| At `3fdbabe` | Result |
| --- | --- |
| GitHub's checks: API, worker, images, self-host, infra | all passed |
| Trust scenarios, matching, held people, roles and acceptance, API | 247 passed |
| Trust scenarios, matching and held people, worker | 78 passed |
| `rehearse-upgrade.mjs --from d2d7e28 --people 5000` | 52 of 52, 4.9 s offline, rollback 8.7 s |
| `rehearse-upgrade.mjs --from 42253d7 --people 2000` | 51 of 51, 5.1 s offline, rollback 8.0 s |
| `rehearse-upgrade.mjs --from 9cc8b875 --people 500` | 54 of 54, 4.0 s offline, rollback 7.1 s |

The first round, at `9cc8b875`, also ran `prove.mjs` of the brief (25 of 25 reads, as on `a1f39a3`), every suite, `scripts/test-selfhost.sh` (75 passed) and the rehearsal from `a1f39a3` (51 of 51) on this machine.

Images were built on a changed Node base (`psql` from the Postgres image, no Debian updates), because Debian's servers cannot be reached from the test machine.

**Not tested:** real data, a Mac, HTTPS outside `test-selfhost.sh`, the bots against live sources, a file written by somebody who does not read JSON.

## Before a release

- [ ] Pick one commit, and let every GitHub check finish on it.
- [ ] `node scripts/rehearse-upgrade.mjs --from <version people run> --to <commit>`.
- [ ] Follow "Checklist for an upgrade" on a restored copy of the real graph.
- [ ] On an empty server, install a file with words of your own, ask its question, open its page section, and install the exported file on a second one.
- [ ] Open a private view and a private fact signed out: neither may show.
- [ ] Copy the open items of "What to fix" into the release notes.
- [ ] Then [RELEASING.md](RELEASING.md). Publishing is a decision of its own.
