# Template files

A template file holds questions that people fill in, and the kinds, fields and links those questions need. It is data: one JSON file that works on any graph, with no change to Rebox. This is version 1 of the format.

**What works today:** the format, its checks and the filling in, as functions in `apps/api/src/templates/`. **Proposed, not built:** installing a file on a graph, its routes, and drawing the inputs in the explorer. The starter templates (CONTRACTS §50) are something else, and stay as they are.

## An example

[`contracts/templates/core/ventures.json`](../contracts/templates/core/ventures.json), with notes. The file itself is plain JSON without comments.

```jsonc
{
  "version": 1,                       // of this format
  "id": "ventures",
  "name": "Startups and backers",
  "description": "Who backs which startup.",

  // Optional. The body of POST /v0/vocabulary (PROTOCOL.md, "Declare"). It only adds.
  // Leave it out when the graph has the words already.
  "vocabulary": {
    "kinds": [
      { "id": "startup", "one": "Startup", "many": "Startups" },
      { "id": "backer", "one": "Backer", "many": "Backers" }
    ],
    "predicates": [
      { "id": "backed_by", "subject_kinds": ["startup"], "object_kind": "backer", "cardinality": "many",
        "meta": { "label": "Backed by", "inverse": "Backs", "filterable": true } }
    ]
  },

  "questions": [
    {
      "id": "shared_backers",

      // These four are a block of a view (CONTRACTS §27).
      "show": "connections",
      "title": "Which backers do two startups share?",
      "note": "A backer counts when both startups name it.",
      "question": {                   // a body of POST /v0/graph…
        "op": "shared",
        "from": { "input": "left" },  // …with places left open
        "to": { "input": "right" },
        "predicates": ["backed_by"]
      },

      // In the order to show them.
      "inputs": [
        { "id": "left", "type": "entry", "label": "Startup", "kinds": ["startup"] },
        { "id": "right", "type": "entry", "label": "Compare with", "kinds": ["startup"] }
      ],

      // Optional. Also ask it on the page of each startup, with that startup as `left`.
      "profile": { "input": "left", "title": "Shared backers" }
    }
  ]
}
```

Filled in with `{"left": "rbx:startup:bracken", "right": "rbx:startup:linden"}`, it is exactly this:

```json
{ "op": "shared", "from": "rbx:startup:bracken", "to": "rbx:startup:linden", "predicates": ["backed_by"] }
```

## One way to save a question

A reusable question is a `connections` block with places left open. Filled in, it is a block like any other, so there is one language for questions and one place for saved answers:

| | What it is | Where it is kept |
| --- | --- | --- |
| Reusable question | a block with places left open, and its inputs | a template file |
| Filled-in question | a body of `POST /v0/graph` | nowhere, until somebody saves it |
| Saved question | the filled-in body | a block of a view (CONTRACTS §27), or an `@graph` view (§16) |

What is saved holds the whole question and no reference to the template. Changing or removing a template never changes a saved view.

## Inputs

Every input has an `id`, a `type` and a `label`, and may have a line of `help`. One without a `default` must be given. There are no optional inputs: write two questions instead.

| `type` | Also takes | Value | Goes in |
| --- | --- | --- | --- |
| `entry` | `kinds`: which kinds it accepts. No `default` | the id of an entry | `from`, `to`, `via`, `network.from`, `network.list`, an item of `network.ids`, `edge.to` in a filter |
| `choice` | `options`: `[{value, label?}]`, `default?` | one of the values | in a filter: `name`, `attr.eq`, `attr.contains`, `edge.property.contains` |
| `text` | `default?` | 1 to 200 characters | the same places as `choice` |
| `year` | `min?`, `max?`, `default?` | a whole number, 1000 to 9999 | in a filter: `attr.eq`, `attr.gte`, `attr.lte`, `edge.start_year.from`, `edge.start_year.to` |

- `{"input": "<id>"}` stands for a whole value. There are no expressions, and text is never read as anything but text.
- Everything else is fixed in the file: the operation, links, directions, kinds, dates and limits.
- One input may fill several places. Each must be used at least once.
- A year goes to a number field. A field that holds a date takes a fixed date only.

## What is refused

`parseTemplate` looks at the file alone. `checkTemplate` also compares it with a graph's vocabulary, with the file's own words added by the rules of `POST /v0/vocabulary`. `bindQuestion` fills in one question. Each says every place that is wrong, before anything is saved or asked:

```json
[{ "path": "questions.0.question.paths.0.0.predicates.0", "message": "explores does not go from concept" }]
```

A path is keys and positions from the top of the file. For a value somebody gave, it is `values.<input>`; when two values do not go together, it can be the place in `question`.

- **Unknown fields and versions**, at any depth.
- **Ids of entries**, anywhere: in a question, a default, a title or a note. Another graph does not have them, and they may be private. For the same reason a filter may not use `crm`.
- **`cursor` and `since`**, which belong to one reading of an answer.
- **Questions that can have no answer**: a link that does not exist or does not go that way, a step that cannot follow the one before, a result of a kind the links do not lead to. Each kind of an `entry` input and each option of a `choice` is tried.
- **Values** that are missing, of another type or kind, out of bounds, or for no input.

The functions read no database. They cannot say whether an entry exists, and they grant nothing: whoever sends the filled-in question to `POST /v0/graph` is answered with what they may see.

## Building on it

```ts
const checked = checkTemplate(json, await vocab.get());          // {ok, template, vocab} or {ok: false, issues}
const filled = bindQuestion(question, values, checked.vocab);    // {ok, request} or {ok: false, issues}
asBlock(question, filled.request);                               // a block for POST /v0/views
```

[`contracts/templates/core/`](../contracts/templates/core/) holds the files to build against:

- `ventures.json` and `literature.json` bring their own words, for a Blank graph. The same code handles both.
- `founders.json` uses the words of People and companies and Funds and rounds, and `works.json` those of Authors and books. Between them they use every type of input.
- `filled.json`: values, and the exact request each gives.
- `invalid.json`: what is refused, and the paths named.

[`contracts/templates/venture/`](../contracts/templates/venture/) holds the questions about founders and investors, with their expected answers. They are the ones to install; `core/founders.json` is only an example.

## Versions

- A server reads the versions it knows and refuses the rest. It never skips a field it does not know, since that could change what a question means.
- Anything added to the format, such as another type of input or another `show`, makes a new version. A server that reads a new version goes on reading version 1, and a version 1 file keeps its meaning.
- `version` is that of the format, not of one template. To tell whether a file changed, compare its content.

Not in version 1: words for dates such as `today-7d` (blocks have them, `POST /v0/graph` does not), a year in a `during` range, inputs that choose a kind or a link, and questions shown as tables, charts or boards.
