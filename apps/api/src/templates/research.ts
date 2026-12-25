import type { SampleEntry } from './sample.js';

const paper = (name: string, published: number, venue: string, areas: string[], cites: string[] = []): SampleEntry => ({
  kind: 'paper',
  name,
  facts: { published, venue },
  links: { in_area: ['area', ...areas], ...(cites.length ? { cites: ['paper', ...cites] as const } : {}) },
});
const researcher = (name: string, description: string, wrote: string[], at: string[], advised: string[] = []): SampleEntry => ({
  kind: 'researcher',
  name,
  facts: { description },
  links: { authored: ['paper', ...wrote], researched_at: ['lab', ...at], ...(advised.length ? { advised: ['researcher', ...advised] as const } : {}) },
});

const NERVOUS = 'A Logical Calculus of the Ideas Immanent in Nervous Activity';
const COMPUTABLE = 'On Computable Numbers, with an Application to the Entscheidungsproblem';
const UNSOLVABLE = 'An Unsolvable Problem of Elementary Number Theory';

/** Real papers from the first decades of computing, by people who have all died. */
export const research: SampleEntry[] = [
  { kind: 'area', name: 'Computability' },
  { kind: 'area', name: 'Information theory' },
  { kind: 'area', name: 'Neural networks' },
  { kind: 'area', name: 'Artificial intelligence' },

  { kind: 'lab', name: 'Princeton University' },
  { kind: 'lab', name: 'University of Cambridge' },
  { kind: 'lab', name: 'University of Manchester' },
  { kind: 'lab', name: 'Bell Labs' },
  { kind: 'lab', name: 'University of Illinois' },
  { kind: 'lab', name: 'Cornell Aeronautical Laboratory' },
  { kind: 'lab', name: 'IBM' },

  paper('Transmission of Information', 1928, 'Bell System Technical Journal', ['Information theory']),
  paper(UNSOLVABLE, 1936, 'American Journal of Mathematics', ['Computability']),
  paper(COMPUTABLE, 1936, 'Proceedings of the London Mathematical Society', ['Computability'], [UNSOLVABLE]),
  paper(NERVOUS, 1943, 'Bulletin of Mathematical Biophysics', ['Neural networks']),
  paper('A Mathematical Theory of Communication', 1948, 'Bell System Technical Journal', ['Information theory'], ['Transmission of Information']),
  paper('Computing Machinery and Intelligence', 1950, 'Mind', ['Artificial intelligence'], [COMPUTABLE, UNSOLVABLE]),
  paper('The Perceptron', 1958, 'Psychological Review', ['Neural networks', 'Artificial intelligence'], [NERVOUS]),
  paper('Some Studies in Machine Learning Using the Game of Checkers', 1959, 'IBM Journal of Research and Development', ['Artificial intelligence']),

  researcher('Ralph Hartley', 'American engineer who measured information before it had a theory.', ['Transmission of Information'], ['Bell Labs']),
  researcher('Alonzo Church', 'American logician, inventor of the lambda calculus.', [UNSOLVABLE], ['Princeton University'], ['Alan Turing']),
  researcher('Alan Turing', 'English mathematician who described the general-purpose computer.', [COMPUTABLE, 'Computing Machinery and Intelligence'], ['University of Cambridge', 'Princeton University', 'University of Manchester']),
  researcher('Warren McCulloch', 'American neurophysiologist, a founder of cybernetics.', [NERVOUS], ['University of Illinois']),
  researcher('Walter Pitts', 'American logician who modelled neurons as logic.', [NERVOUS], []),
  researcher('Claude Shannon', 'American mathematician, the founder of information theory.', ['A Mathematical Theory of Communication'], ['Bell Labs']),
  researcher('Frank Rosenblatt', 'American psychologist who built the perceptron.', ['The Perceptron'], ['Cornell Aeronautical Laboratory']),
  researcher('Arthur Samuel', 'American engineer whose checkers program learned from its own games.', ['Some Studies in Machine Learning Using the Game of Checkers'], ['IBM']),
];
