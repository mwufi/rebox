import type { SampleEntry } from './sample.js';

type Seat = [event: string, title?: string];
interface Member {
  description: string;
  interests: string[];
  groups: [group: string, role?: string][];
  attended?: string[];
  spoke?: Seat[];
}
const member = (name: string, m: Member): SampleEntry => ({
  kind: 'person',
  name,
  facts: { description: m.description, interests: m.interests },
  links: {
    belongs_to: ['group', ...m.groups.map(([to, role]) => ({ to, ...(role ? { props: { role } } : {}) }))],
    ...(m.attended ? { attended: ['event', ...m.attended] as const } : {}),
    ...(m.spoke ? { spoke_at: ['event', ...m.spoke.map(([to, title]) => ({ to, ...(title ? { props: { title } } : {}) }))] as const } : {}),
  },
});
const event = (name: string, event_type: string, starts: string, place: string, description: string): SampleEntry => ({ kind: 'event', name, facts: { event_type, starts, description }, links: { held_at: ['place', place] } });

/** Invented people, groups and places. */
export const community: SampleEntry[] = [
  { kind: 'place', name: 'Foundry Hall' },
  { kind: 'place', name: 'The Reading Room' },

  { kind: 'group', name: 'Hardware Tuesdays', facts: { description: 'People who build physical things, every other Tuesday.' }, links: { hosted: ['event', 'Soldering night', 'Demo night: motors'] } },
  { kind: 'group', name: 'Slow Readers', facts: { description: 'One long book a season.' }, links: { hosted: ['event', 'Middlemarch, part one'] } },

  event('Soldering night', 'Workshop', '2026-01-13', 'Foundry Hall', 'Bring a kit, or fix something from the shelf.'),
  event('Demo night: motors', 'Talk', '2026-02-10', 'Foundry Hall', 'Three short talks and a table of things that spin.'),
  event('Middlemarch, part one', 'Meetup', '2026-01-22', 'The Reading Room', 'Books one to three. Soup at seven.'),

  member('Noor Haddadin', { description: 'Runs Hardware Tuesdays. Builds weather balloons.', interests: ['electronics', 'weather'], groups: [['Hardware Tuesdays', 'Organiser']], attended: ['Soldering night', 'Demo night: motors'] }),
  member('Elio Marchetti-Vance', { description: 'Rewinds old motors and teaches others to.', interests: ['motors', 'repair'], groups: [['Hardware Tuesdays']], attended: ['Soldering night'], spoke: [['Demo night: motors', 'What a washing machine taught me']] }),
  member('Astrid Kowalczyk', { description: 'Mechanical engineer between two projects.', interests: ['robots', 'novels'], groups: [['Hardware Tuesdays'], ['Slow Readers']], attended: ['Demo night: motors', 'Middlemarch, part one'] }),
  member('Theo Banerjee-Cole', { description: 'Keeps the list and the soup for Slow Readers.', interests: ['novels', 'cooking'], groups: [['Slow Readers', 'Organiser']], attended: ['Middlemarch, part one'] }),
];
