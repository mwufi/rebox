import type { SampleEntry } from './sample.js';
import { venture } from './venture.js';

/** The invented companies and their rounds, with what the companies are and make. */
export const market: SampleEntry[] = [
  ...venture,
  { kind: 'company', name: 'Pebble Ventures', facts: { company_type: 'Investment firm', company_size: '11-50' } },
  { kind: 'company', name: 'Saltmarsh Capital', facts: { company_type: 'Investment firm', company_size: '11-50' } },
  { kind: 'company', name: 'Copperleaf AI', facts: { company_type: 'Company', company_size: '11-50', industry: ['Developer tools', 'Artificial intelligence'] }, links: { makes: ['product', 'Copperleaf Review', 'Copperleaf Index'] } },
  { kind: 'company', name: 'Larkspur Robotics', facts: { company_type: 'Company', company_size: '51-200', industry: ['Robotics'] }, links: { makes: ['product', 'Larkspur Arm'] } },
  { kind: 'product', name: 'Copperleaf Review', facts: { description: 'Reads a change to a program and points out what may break.' }, links: { built_with: ['product', 'Copperleaf Index'] } },
  { kind: 'product', name: 'Copperleaf Index', facts: { description: 'Finds where in a large program something is done.' } },
  { kind: 'product', name: 'Larkspur Arm', facts: { description: 'A robot arm for small workshops.' } },
  { kind: 'round', name: 'Larkspur Robotics Series A', facts: { valuation: 110e6, valuation_basis: 'Post-money' } },
];
