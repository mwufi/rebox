import { people } from './people.js';
import type { SampleEntry } from './sample.js';

interface Round {
  stage: string;
  amount: number;
  post_money?: number;
  announced: string;
  led: [kind: 'fund' | 'company' | 'person', name: string][];
  joined?: [kind: 'fund' | 'company' | 'person', name: string][];
}
const round = (company: string, r: Round): SampleEntry[] => {
  const name = `${company} ${r.stage}`;
  const by = (predicate: string, list: Round['led'] = []) => list.map(([kind, who]): SampleEntry => ({ kind, name: who, links: { [predicate]: ['round', { to: name, from: r.announced }] } }));
  return [
    { kind: 'round', name, facts: { stage: r.stage, amount: r.amount, ...(r.post_money ? { post_money: r.post_money } : {}), announced: r.announced } },
    { kind: 'company', name: company, links: { raised: ['round', { to: name, from: r.announced }] } },
    ...by('led', r.led),
    ...by('took_part_in', r.joined),
  ];
};
const fund = (name: string, vintage_year: number, fund_size: number, firm: string): SampleEntry => ({ kind: 'fund', name, facts: { vintage_year, fund_size }, links: { managed_by: ['company', firm] } });

/** The invented people and companies, and how they were paid for. */
export const venture: SampleEntry[] = [
  ...people,
  { kind: 'company', name: 'Saltmarsh Capital', facts: { description: 'Growth investor in industrial and infrastructure companies.', domain: 'saltmarsh.example', founded_year: 2009, headcount: 31 } },
  fund('Pebble Fund I', 2016, 24e6, 'Pebble Ventures'),
  fund('Pebble Fund II', 2022, 60e6, 'Pebble Ventures'),
  fund('Saltmarsh Growth III', 2021, 450e6, 'Saltmarsh Capital'),

  ...round('Quillwork', { stage: 'Seed', amount: 4.2e6, post_money: 21e6, announced: '2024-04-02', led: [['fund', 'Pebble Fund II']] }),
  ...round('Copperleaf AI', { stage: 'Pre-seed', amount: 1.1e6, announced: '2022-08-01', led: [['person', 'Priya Venkataraman-Holt']] }),
  ...round('Copperleaf AI', { stage: 'Seed', amount: 6e6, post_money: 32e6, announced: '2023-04-20', led: [['fund', 'Pebble Fund II']] }),
  ...round('Brightkiln', { stage: 'Seed', amount: 5.5e6, post_money: 26e6, announced: '2023-09-12', led: [['fund', 'Saltmarsh Growth III']], joined: [['fund', 'Pebble Fund II']] }),
  ...round('Tidewater Labs', { stage: 'Seed', amount: 3e6, announced: '2020-06-15', led: [['fund', 'Pebble Fund I']], joined: [['person', 'Ruth Abernathy-Lowe']] }),
  ...round('Tidewater Labs', { stage: 'Series A', amount: 18e6, post_money: 95e6, announced: '2022-10-04', led: [['fund', 'Saltmarsh Growth III']], joined: [['fund', 'Pebble Fund I']] }),
  ...round('Larkspur Robotics', { stage: 'Series A', amount: 22e6, post_money: 110e6, announced: '2024-01-18', led: [['fund', 'Saltmarsh Growth III']] }),
];
