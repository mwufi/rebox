# Template files

A template file holds questions that people fill in, and the kinds, fields and links those questions need. It is data: one JSON file that works on any graph, with no change to Rebox. This is version 1 of the format.

**What works today:** the format, its checks, installing a file on a running graph, filling questions in, and taking a file to another graph, over HTTP and in the explorer ([GRAPH.md](GRAPH.md), "Reusable questions"). The starter templates (CONTRACTS §50) are something else, and stay as they are.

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
| Reusable question | a block with places left open, and its inputs | a template file, and table `question_template` of each graph it is installed on |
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

The functions `parseTemplate`, `checkTemplate` and `bindQuestion` read no database. They cannot say whether an entry exists, and they grant nothing: whoever sends the filled-in question to `POST /v0/graph` is answered with what they may see.

## Install

| Method + path | Effect |
| --- | --- |
| `POST /v0/admin/question-templates/preview {"template"}` | steward: what installing this file would do, and a `basis`. Writes nothing |
| `POST /v0/admin/question-templates {"template", "basis"}` | steward: does it → `{state}` |
| `GET /v0/questions` | anyone who can read: the installed templates and their questions, each with its `revision` |
| `POST /v0/questions/fill {"template", "question", "revision", "values"}` | anyone who can read: `{request, block}`, a body of `POST /v0/graph` and a block for `POST /v0/views` |
| `POST /v0/questions/draft {"text"}` | anyone who can read: which installed question a sentence means, or why none (below) |
| `GET /v0/question-templates/:id` | anyone who can read: the file, for another graph |

[`contracts/templates/install.json`](../contracts/templates/install.json) has a request and the exact answer for each, errors included. The tests run it.

By hand, with `jq` and a steward's token in `$TOKEN`:

```sh
post() { curl -sS "$REBOX/v0/admin/question-templates$1" -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d @-; }
jq '{template: .}' my.json | post /preview | tee preview.json      # read it
jq --slurpfile p preview.json '{template: ., basis: $p[0].basis}' my.json | post ''
```

- **Who.** Kinds and fields are a steward's to add (CONTRACTS §17), and so are the questions about them. App keys and assistants cannot install.
- **A preview uses the checks of the installation.** `state` is `new`, `changed` or `installed`. It lists the kinds and fields that are added, those that get more kinds (`widens`) and those the graph has; which questions are new or changed, and the kinds of page that show them (`pages`); and the questions this version no longer has (`removes`).
- **What was shown is what is done.** `basis` stands for the preview. When the graph or the installed version has changed in a way that matters, the answer is a 409 `stale_preview` with a new `preview`, and nothing is written.
- **All or nothing.** The words, the questions and the lines in the security log are one transaction. No build or restart is needed.
- **It only adds words.** What the graph has keeps its name, settings and records. A field of another type is a conflict (400 `invalid_template`, with `issues`). Who can read and write, pipelines and entries are not touched. Dropping a question from a file never deletes a kind or a field.
- **Again is nothing.** The same file twice, or a file exported here, answers `{"state": "installed"}` and writes nothing, whatever `basis` it names.
- **One version at a time.** A file replaces the installed one with the same `id`, whole. Saved views hold their whole question, so they stay as they are.
- **A `revision` is that of one question.** It changes when the question does, not when its neighbours do. `fill` answers 409 `other_revision` for any but the installed one, so a kept address never takes a new meaning.
- **A question can stop working** when somebody changes a field it needs. It stays listed, with `issues` that say why; their paths start at the question.
- **Filling in reads no entries.** It cannot tell whether one exists. `POST /v0/graph` answers as it does everyone.

There is no route to remove a template yet.

The address of a question in the explorer is `/explore?op=ask&q=<template>.<question>&v=<revision>&in.<input>=<value>`. Without `v` it is the installed question. An input that is left out takes its default.

## In ordinary words

`POST /v0/questions/draft` reads a sentence of at most 300 characters and answers with a question to look at. It runs nothing and writes nothing, and names are looked up under the caller's own view. No model is called and no text leaves the server.

| `state` | Also has | Meaning |
| --- | --- | --- |
| `proposed` | `template`, `question`, `revision`, `values`, `assumptions`, `request` | the whole sentence was understood. `request` is what `fill` gives for `values` |
| `clarify` | `message`, `needs: [{input, message, options?}]`, `try`, and the question with the `values` it has so far | an input is unclear, with the entries it could be; or, without a question, `try` has clearer wordings |
| `unsupported` | `reason`, `message`, `try` | `action`, `sequence`, `sort`, `count`, `exclude`, `not_installed` or `unknown` |

- **Every word counts.** A sentence with a word left over gives no draft, so a wish is never dropped in silence. "Founded a company after leaving" is refused, because the question behind it checks the job and the founding apart.
- **No guessed entries.** A name is taken when exactly one entry the caller can see has it, or, failing that, when exactly one has all its words; `assumptions` then says which. Otherwise the input stays open. A hidden entry is answered like one that does not exist.
- **It only reads.** "Email them" or "delete" is an `action`, which does nothing.
- **It knows a few questions,** eight of [`venture/`](../contracts/templates/venture/), `works_by_theme` and `theme_between_works` of [`literature/`](../contracts/templates/literature/), and [`drafts/connections.json`](../contracts/templates/drafts/connections.json). It uses one only where the installed question asks exactly the same, whatever its title. The phrases are in `apps/api/src/drafts/phrases.ts`.

[`contracts/templates/drafts/`](../contracts/templates/drafts/) has the labelled prompts and [what Rebox makes of each](../contracts/templates/drafts/RESULTS.md). Wordings that nobody planned for are mostly refused.

## Export

`GET /v0/question-templates/:id` gives the installed questions with every kind, field and link they name, as this graph has them now, so a Blank graph can take the file even when the questions used the words of a starter template. A question that names no links means whatever links a graph has; the file cannot bring those.

It holds words and questions only: no entries, ids, samples, accounts, keys, access or pipelines. Of a field that every kind has, such as `description`, it names only the kinds of this template.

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
