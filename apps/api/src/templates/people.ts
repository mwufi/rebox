import type { SampleEntry } from './sample.js';

type Investment = [company: string, from: string];
const investments = (list?: Investment[]): SampleEntry['links'] =>
  list ? { invested_in: ['company', ...list.map(([to, from]) => ({ to, from }))] } : {};

interface Company {
  description: string;
  domain: string;
  year: number;
  headcount: number;
  place: string;
  batch?: string;
  invested?: Investment[];
}
const company = (name: string, c: Company, launch?: { name: string; day: string; points: number }): SampleEntry[] => [
  {
    kind: 'company',
    name,
    facts: {
      description: c.description,
      domain: c.domain,
      website: `https://${c.domain}`,
      founded_year: c.year,
      headcount: c.headcount,
      ...(c.batch ? { yc_batch: c.batch } : {}),
    },
    links: {
      based_in: ['place', c.place],
      ...investments(c.invested),
      ...(launch ? { launched: ['launch', { to: launch.name, from: launch.day }] as const } : {}),
    },
  },
  ...(launch ? [{ kind: 'launch', name: launch.name, facts: { points: launch.points } }] : []),
];

interface Person {
  headline: string;
  place: string;
  jobs: [company: string, title: string, from: string, until?: string][];
  founded?: string[];
  ceo?: string;
  invested?: Investment[];
}
const person = (name: string, p: Person): SampleEntry => ({
  kind: 'person',
  name,
  facts: { headline: p.headline },
  links: {
    based_in: ['place', p.place],
    worked_at: ['company', ...p.jobs.map(([to, title, from, until]) => ({ to, from, until, props: { title } }))],
    ...(p.founded ? { founded: ['company', ...p.founded] as const } : {}),
    ...(p.ceo ? { ceo_of: ['company', p.ceo] as const } : {}),
    ...investments(p.invested),
  },
});

const SF = 'San Francisco';

/** Invented people and companies: every name is made up and every domain ends in .example. */
export const people: SampleEntry[] = [
  { kind: 'place', name: SF },
  { kind: 'place', name: 'Oakland' },
  { kind: 'place', name: 'Palo Alto' },

  ...company('Halyard Data', { description: 'Streaming warehouse for operational analytics. Half the founders here once worked at it.', domain: 'halyard.example', year: 2014, headcount: 640, place: SF }),
  ...company('Quillwork', { description: 'Turns intake calls into first drafts for small law firms.', domain: 'quillwork.example', year: 2023, headcount: 11, batch: 'W24', place: SF }, { name: 'Launch HN: Quillwork, first drafts for small law firms', day: '2024-02-20', points: 312 }),
  ...company('Larkspur Robotics', { description: 'Pick-and-place arms for mid-size grocery warehouses.', domain: 'larkspur.example', year: 2021, headcount: 38, batch: 'S22', place: 'Oakland' }, { name: 'Launch HN: Larkspur, arms for grocery warehouses', day: '2022-07-26', points: 187 }),
  ...company('Tidewater Labs', { description: 'Preview environments for every pull request.', domain: 'tidewater.example', year: 2020, headcount: 54, batch: 'W21', place: SF }, { name: 'Show HN: Tidewater, a preview environment for every PR', day: '2021-01-12', points: 541 }),
  ...company('Brightkiln', { description: 'Thermal batteries that store cheap midday solar for industrial heat.', domain: 'brightkiln.example', year: 2022, headcount: 19, batch: 'S23', place: 'Oakland' }, { name: 'Launch HN: Brightkiln, thermal batteries for factory heat', day: '2023-08-01', points: 266 }),
  ...company('Copperleaf AI', { description: 'Evaluation tools for teams shipping language-model features.', domain: 'copperleaf.example', year: 2022, headcount: 23, batch: 'W23', place: SF }, { name: 'Show HN: Copperleaf, regression tests for prompts', day: '2023-02-07', points: 428 }),
  ...company('Fernhill Bio', { description: 'Cloud lab automation for early-stage biotech.', domain: 'fernhill.example', year: 2019, headcount: 72, place: 'Palo Alto' }),
  ...company('Pebble Ventures', { description: 'Pre-seed fund backing technical founders in the Bay Area.', domain: 'pebble.example', year: 2016, headcount: 6, place: SF, invested: [['Copperleaf AI', '2023-04-20'], ['Brightkiln', '2023-09-12'], ['Quillwork', '2024-04-02']] }),

  person('Odile Fernsby', { headline: 'Co-founder and CEO at Quillwork. Previously a legal-tech product manager.', place: SF, jobs: [['Halyard Data', 'Product Manager', '2017-03-01', '2021-08-31'], ['Quillwork', 'CEO', '2023-06-01']], founded: ['Quillwork'], ceo: 'Quillwork' }),
  person('Tomás Reyes-Oduya', { headline: 'Co-founder and CTO at Quillwork.', place: SF, jobs: [['Halyard Data', 'Staff Engineer', '2016-01-11', '2022-02-28'], ['Tidewater Labs', 'Founding Engineer', '2022-03-01', '2023-05-31'], ['Quillwork', 'CTO', '2023-06-01']], founded: ['Quillwork'] }),
  person('Maren Lockhart', { headline: 'Robotics. Founder of Larkspur.', place: 'Oakland', jobs: [['Larkspur Robotics', 'CEO', '2021-02-01']], founded: ['Larkspur Robotics'], ceo: 'Larkspur Robotics' }),
  person('Idris Calloway', { headline: 'Controls engineer and co-founder at Larkspur Robotics.', place: 'Oakland', jobs: [['Halyard Data', 'Software Engineer', '2015-06-01', '2018-12-31'], ['Larkspur Robotics', 'CTO', '2021-02-01']], founded: ['Larkspur Robotics'] }),
  person('Priya Venkataraman-Holt', { headline: 'Founder at Tidewater Labs. Ran infrastructure at Halyard.', place: SF, jobs: [['Halyard Data', 'Infrastructure Lead', '2014-09-01', '2020-03-31'], ['Tidewater Labs', 'CEO', '2020-04-01']], founded: ['Tidewater Labs'], ceo: 'Tidewater Labs', invested: [['Copperleaf AI', '2022-08-01']] }),
  person('Selin Achterberg', { headline: 'Thermal storage. Co-founder of Brightkiln.', place: 'Oakland', jobs: [['Fernhill Bio', 'Hardware Engineer', '2019-07-01', '2022-05-31'], ['Brightkiln', 'CEO', '2022-06-01']], founded: ['Brightkiln'], ceo: 'Brightkiln' }),
  person('Kofi Almeida', { headline: 'Evaluation, agents and careful reliability work.', place: SF, jobs: [['Halyard Data', 'ML Engineer', '2018-02-01', '2022-01-31'], ['Copperleaf AI', 'CEO', '2022-02-01']], founded: ['Copperleaf AI'], ceo: 'Copperleaf AI' }),
  person('Wren Castellanos', { headline: 'Co-founder at Copperleaf AI.', place: SF, jobs: [['Tidewater Labs', 'Engineer', '2020-09-01', '2022-01-31'], ['Copperleaf AI', 'CTO', '2022-02-01']], founded: ['Copperleaf AI'] }),
  person('Hollis Ferrante', { headline: 'Lab automation. Founder of Fernhill Bio.', place: 'Palo Alto', jobs: [['Fernhill Bio', 'CEO', '2019-01-01']], founded: ['Fernhill Bio'], ceo: 'Fernhill Bio' }),
  person('Ruth Abernathy-Lowe', { headline: 'General partner at Pebble Ventures.', place: SF, jobs: [['Halyard Data', 'VP Engineering', '2014-03-01', '2016-06-30'], ['Pebble Ventures', 'General Partner', '2016-07-01']], founded: ['Pebble Ventures'], invested: [['Tidewater Labs', '2020-06-15']] }),
  person('Bram O’Connell', { headline: 'Data engineer at Tidewater Labs.', place: SF, jobs: [['Halyard Data', 'Data Engineer', '2016-04-01', '2019-10-31'], ['Tidewater Labs', 'Data Engineer', '2019-11-01']] }),
  person('Inés Takahashi', { headline: 'Engineering manager at Halyard Data.', place: SF, jobs: [['Halyard Data', 'Engineering Manager', '2015-02-01']] }),
];
