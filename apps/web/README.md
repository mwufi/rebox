# The explorer

React and Vite, served by `apps/api` in production. `pnpm --filter @rebox/web dev` runs it against `API_URL` (default `http://localhost:3000`).

| Where | What |
| --- | --- |
| `src/ui` | Controls and the data table. They know nothing about graphs. Use these before writing a new one |
| `src/frame` | What surrounds every page: graphs, sidebar, search palette, the full pages for signing in |
| `src/components` | Parts that know the graph: facts, sources, history, editing, the graph drawing |
| `src/pages` | One file for each address |
| `src/crm` | The team's and a person's own space |
| `src/lib` | Reading, caching, sessions, words. Pure code has its tests in `test/` |
| `src/styles` | One file for each area; `base.css` holds the tokens |

## Words

People read graph, entry, kind, field, link, fact, suggestion and bot. They never read entity, predicate, claim, layer or worker. Who can see a thing is always Everyone, Team or Only me; on a graph for members only, Everyone reads All members.

A graph can be about anything, so nothing may assume people or companies. `kindLabel`, `oneKind` and `labelOf` say what this graph calls a kind or a field. `useKinds` gives the kinds to offer.

## Look

- The frame is painted in the graph's colour (`--frame`, from the graph's address). That colour is also the only accent. White or black sheets sit inside it.
- What only some can see is underlined in the colour of its space: solid for Team, dotted for Only me (`data-space` on the row, `.said` or `.entity-name` on the words). Shared facts have no mark. Whatever adds a fact or an entry asks who can see it (`AudiencePicker`), and its button says the answer. Its paper (`--space-paper`) shows only while the lens (`src/components/Lens.tsx`) points at it.
- Six text sizes, `--t-xs` to `--t-2xl`. One typeface; the monospaced one is for ids and JSON only.
- Separate with space first, then a hairline (`--rule-2`). No boxes inside boxes.
- Every colour is a token with a light and a dark value.
- Below 860 px a table is a list and the sidebar is a drawer.
- Write a sentence only where a person would be stuck without it.

## Reading and changing

- `useApi()` is the client for the graph on the page. `useAsync(key, read)` caches by key; `clearCache()` after a change reads everything again.
- `useSession().card.you.can` says what this person may do. `useMayEdit()` is `publish`, `suggest` or null. Leave out what a person may not do; the server refuses it as well.
- Every fact has a `SourceButton` near it. Changes go through `EditFact` and `useAddEntry`, so they carry a source and can be undone.
- `sentence(err)` turns any failure into words to show.

## Rules that protect people

- The browser runs scripts from this server only: no inline scripts, outside fonts or embeds. A link that came from a graph is a link only when it is http or https.
- Another graph is asked only when the person asks, and never one whose identity check says `changed`.
- The explorer and a graph may be different versions. Treat every field added to the API after v0 as possibly missing.

## Checks

`pnpm --filter @rebox/web typecheck`, `test` and `build`. Then look at the page at 1440 and 390 pixels wide, in light and dark, with no entries, with one, and with thousands.
