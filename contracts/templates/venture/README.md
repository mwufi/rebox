# Founders and investors

Two template files in the format of [docs/TEMPLATES.md](../../../docs/TEMPLATES.md). `../core/founders.json` is only an example of the format; these are the questions to install.

| File | Needs the starter template | Questions |
| --- | --- | --- |
| `founders.json` | People and companies | former job, employer and founding years; founders who used to work at a company; who worked there at the same time; shared contacts; a path to a person or firm |
| `investors.json` | Funds and rounds | firms at a stage, in any or some years; funds; people; who is named in a company's rounds; who invested in it directly |

Three of them also go on a page: founders who used to work here and investors in its rounds on a company, and who worked at the same time on a person. Each needs nothing but that entry. Direct investors do not, because a company's page lists them already.

`fixture.json` adds synthetic entries for what the sample lacks. `expected.json` has the values, the exact request and the exact answers of each question. `shared_contacts` is not in it, because contacts are private and nobody who is signed out has an answer. `apps/api/test/template-venture.test.ts` checks all of it:

```sh
pnpm --filter @rebox/api exec vitest run test/template-venture.test.ts
```

## What an answer does not say

- **Which came first.** The job and the founding are checked apart, and the format has no way to compare them. Dee Frost in the fixture founded a company while still at Harbor Mill, and is found.
- **That somebody left the company.** The job ended. They may have another one there.
- **That somebody will introduce you.** A path is a connection. Two people can share an employer without having met.
- **Everything, on a large graph.** A question by stage starts from at most 100 rounds and is marked `truncated` beyond that. `stage_firms_in_years` narrows it.
