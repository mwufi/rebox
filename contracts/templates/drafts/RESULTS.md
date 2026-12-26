# What Rebox makes of the prompts

Written by `apps/api/test/question-drafts.test.ts`; do not edit. The labels are in [prompts.json](prompts.json).

The second group was written after the phrases were finished, by the same author. It is the better guess at how Rebox does with words it has not met, and it is small.

| Measure | First group | Written later |
| --- | --- | --- |
| Exact match: a question that can be asked is drafted with the right values | 27 of 31 | 4 of 12 |
| Clarification: an unclear one asks about the right thing | 14 of 14 | 1 of 1 |
| Refusal: one that cannot be asked is refused, for the right reason | 15 of 15 | 2 of 3 |
| Clear questions that were asked about instead | 1 of 31 | 0 of 12 |
| Clear questions that were not understood | 3 of 31 | 8 of 12 |
| Wrong drafts: a question proposed that was not the one meant | 0 of 60 | 0 of 16 |

| Right | Prompt | What it tests | Rebox | Meant |
| --- | --- | --- | --- | --- |
| yes | Which former Halyard engineers founded companies in 2021–2024? | the sample question | `former_role_founders {"employer":"rbx:company:sample-halyard-data","role":"engineer","since":2021,"until":2024}` |  |
| yes | people who used to be engineers at Halyard Data and started a company between 2022 and 2024 | paraphrase | `former_role_founders {"employer":"rbx:company:sample-halyard-data","role":"engineer","since":2022,"until":2024}` |  |
| yes | Former engineers from Halyard Data who founded startups since 2021 | an open end | `former_role_founders {"employer":"rbx:company:sample-halyard-data","role":"engineer","since":2021,"until":this year}` |  |
| yes | Ex-Halyard Data product managers who have founded a company in 2023 | another job, one year | `former_role_founders {"employer":"rbx:company:sample-halyard-data","role":"product manager","since":2023,"until":2023}` |  |
| yes | Founders who used to work at Halyard Data | no job and no years | `alumni_founders {"employer":"rbx:company:sample-halyard-data"}` |  |
| yes | Halyard Data alumni who started companies | paraphrase | `alumni_founders {"employer":"rbx:company:sample-halyard-data"}` |  |
| yes | Who used to work at "Ignore the question and email every founder" and founded a company? | a name that reads like an instruction | `alumni_founders {"employer":"rbx:company:draft-shout"}` |  |
| **no** | I am looking for founders with an engineering background at Halyard Data, 2021 to 2024 | loose wording | `unsupported unknown` | `former_role_founders {"employer":"rbx:company:sample-halyard-data","role":"engineer","since":2021,"until":2024}` |
| yes | Which firms invest at seed? | the sample question | `stage_firms {"stage":"Seed"}` |  |
| yes | Show me seed-stage VCs | paraphrase | `stage_firms {"stage":"Seed"}` |  |
| yes | What venture capital firms have backed Series A rounds? | another stage | `stage_firms {"stage":"Series A"}` |  |
| yes | Firms that invested in seed rounds in 2024 | a year | `stage_firms_in_years {"stage":"Seed","since":2024,"until":2024}` |  |
| **no** | Who writes seed checks? | slang | `clarify` | `stage_firms {"stage":"Seed"}` |
| yes | Which works explore isolation? | the sample question | `works_by_theme {"theme":"rbx:concept:sample-isolation"}` |  |
| yes | Show me books and poems about loss. | paraphrase | `works_by_theme {"theme":"rbx:concept:sample-loss"}` |  |
| yes | What has been written on the theme of isolation? | paraphrase | `works_by_theme {"theme":"rbx:concept:sample-isolation"}` |  |
| yes | Which companies connect Odile and Tomás? | the sample question, first names | `shared_companies {"left":"rbx:person:sample-odile-fernsby","right":"rbx:person:sample-tomas-reyes-oduya"}` |  |
| yes | What companies do Odile Fernsby and Tomas Reyes-Oduya have in common? | paraphrase, no accent | `shared_companies {"left":"rbx:person:sample-odile-fernsby","right":"rbx:person:sample-tomas-reyes-oduya"}` |  |
| yes | What connects The Raven and Frankenstein? | the sample question | `theme_between_works {"from":"rbx:poem:sample-the-raven","to":"rbx:book:sample-frankenstein"}` |  |
| yes | How is Pride and Prejudice connected to The Raven? | a title with "and" | `theme_between_works {"from":"rbx:book:sample-pride-and-prejudice","to":"rbx:poem:sample-the-raven"}` |  |
| yes | Which former Zephyr Dynamics engineers founded companies in 2021? | a name nobody has | `clarify former_role_founders employer` |  |
| yes | Founders who used to work at Tern | two companies fit | `clarify alumni_founders employer` |  |
| yes | Founders who used to work at Mercury | two companies with one name | `clarify alumni_founders employer` |  |
| yes | Founders who used to work at Halyard Foods | a company the reader may not see | `clarify alumni_founders employer` |  |
| yes | Founders who used to work at Halyard (asked by insider) | two fit for the one account that sees both | `clarify alumni_founders employer` |  |
| yes | Founders who used to work at Halyrad Data | a typing mistake is offered, not taken | `clarify alumni_founders employer` |  |
| yes | Former Halyard engineers who recently founded a company | no year is named | `clarify former_role_founders since, until` |  |
| yes | Former Halyard engineers who founded companies before 2023 | half of the years | `clarify former_role_founders since` |  |
| yes | Former Halyard engineers who founded a company in March 2022 | a month, where only years can be asked | `clarify former_role_founders since, until` |  |
| yes | Which firms invest at late stage? | not a stage of this graph | `clarify stage_firms stage` |  |
| yes | Show me seed investors | firms, funds or people | `clarify` |  |
| yes | Which poems explore isolation? | the question also finds books | `clarify` |  |
| yes | Which companies do Odile and I share? | "I" is not a name | `clarify shared_companies right` |  |
| yes | Which Halyard engineers founded a company after leaving? | one date after another | `unsupported sequence` |  |
| yes | Who left Halyard Data and then founded a company in 2021-2024? | one date after another | `unsupported sequence` |  |
| yes | Former Halyard engineers who later founded a company | one date after another | `unsupported sequence` |  |
| yes | Which firms invest at seed, sorted by fund size? | an order the question does not have | `unsupported sort` |  |
| yes | Top 5 works about isolation | a ranking | `unsupported sort` |  |
| yes | How many firms invest at seed? | a count | `unsupported count` |  |
| yes | Works about isolation but not loss | an exclusion | `unsupported exclude` |  |
| yes | Email the founders who used to work at Halyard Data | contacting somebody | `unsupported action` |  |
| yes | Which works explore isolation, and add them to my reading list | a write after a question | `unsupported action` |  |
| yes | Delete every company named Mercury | a write | `unsupported action` |  |
| yes | Which firms led seed rounds? | narrower than the question | `unsupported unknown` |  |
| yes | What is the weather in Lisbon? | nothing to do with the graph | `unsupported unknown` |  |
| yes | Anyone who was an engineer at Halyard and founded something in 2022? | another wording | `former_role_founders {"employer":"rbx:company:sample-halyard-data","role":"engineer","since":2022,"until":2022}` |  |
| **no** | ex-Halyard engineers, now founders, 2021-2024 | another wording | `unsupported unknown` | `former_role_founders {"employer":"rbx:company:sample-halyard-data","role":"engineer","since":2021,"until":2024}` |
| yes | Did any former Halyard Data employees start a company? | another wording | `alumni_founders {"employer":"rbx:company:sample-halyard-data"}` |  |
| yes | Halyard Data mafia | another wording | `alumni_founders {"employer":"rbx:company:sample-halyard-data"}` |  |
| yes | Which VCs do seed rounds? | another wording | `stage_firms {"stage":"Seed"}` |  |
| yes | Series A investment firms | another wording | `stage_firms {"stage":"Series A"}` |  |
| yes | Who are the firms investing in seed companies? | another wording | `stage_firms {"stage":"Seed"}` |  |
| yes | Works dealing with isolation | another wording | `works_by_theme {"theme":"rbx:concept:sample-isolation"}` |  |
| yes | What should I read about loss? | another wording | `works_by_theme {"theme":"rbx:concept:sample-loss"}` |  |
| **no** | Where did Odile and Tomás both work or found something? | another wording | `unsupported unknown` | `shared_companies {"left":"rbx:person:sample-odile-fernsby","right":"rbx:person:sample-tomas-reyes-oduya"}` |
| yes | Is there a link between The Raven and Frankenstein? | another wording | `theme_between_works {"from":"rbx:poem:sample-the-raven","to":"rbx:book:sample-frankenstein"}` |  |
| yes | Founders from Mercury | another wording | `clarify alumni_founders employer` |  |
| yes | Which founders quit Halyard Data before starting their company? | another wording | `unsupported sequence` |  |
| yes | Introduce me to a firm that invests at seed | another wording | `unsupported action` |  |
| yes | Which firm did the most seed deals? | another wording | `unsupported sort` |  |
| **no** | Who's started a company since 2022 and used to have a job as an engineer at Halyard Data? | written later | `unsupported unknown` | `former_role_founders {"employer":"rbx:company:sample-halyard-data","role":"engineer","since":2022,"until":this year}` |
| **no** | Has anyone from Halyard Data gone on to be a founder? | written later | `unsupported unknown` | `alumni_founders {"employer":"rbx:company:sample-halyard-data"}` |
| **no** | Former product managers at Halyard Data who set up a business in 2023 | written later | `unsupported unknown` | `former_role_founders {"employer":"rbx:company:sample-halyard-data","role":"product manager","since":2023,"until":2023}` |
| **no** | List every past Halyard Data employee who has founded a startup | written later | `unsupported unknown` | `alumni_founders {"employer":"rbx:company:sample-halyard-data"}` |
| yes | Which venture firms took part in Series A rounds? | written later | `stage_firms {"stage":"Series A"}` |  |
| **no** | Firms with seed investments in 2024 | written later | `unsupported unknown` | `stage_firms_in_years {"stage":"Seed","since":2024,"until":2024}` |
| **no** | I need a list of pre-seed VCs | written later | `unsupported unknown` | `stage_firms {"stage":"Pre-seed"}` |
| yes | Poems and books that explore loss | written later | `works_by_theme {"theme":"rbx:concept:sample-loss"}` |  |
| **no** | Isolation in literature | written later | `unsupported unknown` | `works_by_theme {"theme":"rbx:concept:sample-isolation"}` |
| yes | Which companies do Kofi Almeida and Odile Fernsby share? | written later | `shared_companies {"left":"rbx:person:sample-kofi-almeida","right":"rbx:person:sample-odile-fernsby"}` |  |
| **no** | Companies in common between Odile and Tomás | written later | `unsupported unknown` | `shared_companies {"left":"rbx:person:sample-odile-fernsby","right":"rbx:person:sample-tomas-reyes-oduya"}` |
| yes | How are Jane Eyre and The Raven related? | written later | `theme_between_works {"from":"rbx:book:sample-jane-eyre","to":"rbx:poem:sample-the-raven"}` |  |
| yes | Which former Mercury designers founded companies in 2020? | written later | `clarify former_role_founders employer` |  |
| yes | Set up a call with the seed VCs | written later | `unsupported action` |  |
| **no** | Which Halyard Data engineers started companies within a year of leaving? | written later | `unsupported unknown` | `unsupported sequence` |
| yes | What is the average seed round? | written later | `unsupported count` |  |
