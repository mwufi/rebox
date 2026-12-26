# Literary catalog

`catalog.json` is a [template file](../../../docs/TEMPLATES.md) with four questions about books and poems. It works on a graph with Authors and books, and brings its own words to one without. Installing it and drawing its inputs are separate work.

| Question | Asked on the page of | Answers with |
| --- | --- | --- |
| `works_by_theme` | a concept | books and poems, each with its author when one is known |
| `works_by_author` | an author | books and poems, each with its themes |
| `related_works` | a book or a poem | works that share themes, and which themes |
| `theme_between_works` | nothing, it takes two works | the links from one work to the other |

`wrote` goes from an author to a book, `composed` from an author to a poem, and `explores` from a work to a theme. An answer keeps those directions: The Raven → Isolation ← Frankenstein.

## Other files

- `examples.json`: questions in ordinary words, the filled-in question each one means, and the names in the answer on the sample. The first is the five works about isolation.
- `contested.json`: two reviews that read one theme of a poem differently, and a novel with no known author.
- `unrelated.json`: a book by the author of that poem that shares no theme with it.

The last two are invented. `apps/api/test/template-literature.test.ts` runs all of it.

## Themes are readings

A theme is a claim that somebody makes about a work, so give each `explores` link its source, and put what that source makes of the theme in `value.reading`. Two sources with different readings are both kept, each with its own quote. `POST /v0/evidence` calls the second one `differs`, which here means another opinion, not a mistake.

Withdrawing a claim removes a source's own reading. It is not a way to disagree with somebody else's.
