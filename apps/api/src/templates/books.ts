import type { SampleEntry } from './sample.js';

const themes: Record<string, string[]> = {
  Frankenstein: ['Isolation', 'Ambition'],
  'The Last Man': ['Loss', 'Isolation'],
  'Wuthering Heights': ['Loss'],
  'Jane Eyre': ['Isolation', 'Independence'],
  'Pride and Prejudice': ['Independence'],
  'The Narrative of Arthur Gordon Pym of Nantucket': ['Isolation'],
};

const book = (name: string, published: number, genres: string[], description: string, series?: [string, number]): SampleEntry => ({
  kind: 'book',
  name,
  facts: { published, language: 'English', description },
  links: {
    in_genre: ['genre', ...genres],
    ...(themes[name] ? { explores: ['concept', ...themes[name]] as const } : {}),
    ...(series ? { part_of: ['series', { to: series[0], props: { number: series[1] } }] as const } : {}),
  },
});
const author = (name: string, born: string, died: string, description: string, wrote: string[], influenced: string[] = []): SampleEntry => ({
  kind: 'author',
  name,
  facts: { born, died, description },
  links: { wrote: ['book', ...wrote], ...(name === 'Edgar Allan Poe' ? { composed: ['poem', 'The Raven', 'Annabel Lee'] as const } : {}), ...(influenced.length ? { influenced: ['author', ...influenced] as const } : {}) },
});

/** Real authors and books, all long out of copyright. */
export const books: SampleEntry[] = [
  { kind: 'concept', name: 'Isolation', links: { related_idea: ['concept', 'Loss'] } },
  { kind: 'concept', name: 'Loss' },
  { kind: 'concept', name: 'Ambition' },
  { kind: 'concept', name: 'Independence' },
  { kind: 'poem', name: 'The Raven', facts: { language: 'English' }, links: { explores: ['concept', 'Loss', 'Isolation'] } },
  { kind: 'poem', name: 'Annabel Lee', facts: { language: 'English' }, links: { explores: ['concept', 'Loss'] } },
  { kind: 'genre', name: 'Gothic fiction' },
  { kind: 'genre', name: 'Science fiction' },
  { kind: 'genre', name: 'Detective fiction' },
  { kind: 'genre', name: 'Novel of manners' },
  { kind: 'series', name: 'Sherlock Holmes', facts: { description: 'Four novels and 56 short stories about a consulting detective.' } },

  book('The Mysteries of Udolpho', 1794, ['Gothic fiction'], 'Emily St. Aubert is shut away in a castle in the Apennines.'),
  book('Sense and Sensibility', 1811, ['Novel of manners'], 'Elinor and Marianne Dashwood lose their home and look for a new footing.'),
  book('Pride and Prejudice', 1813, ['Novel of manners'], 'Elizabeth Bennet and Mr Darcy misjudge each other.'),
  book('Emma', 1815, ['Novel of manners'], 'A confident matchmaker is wrong about nearly everyone.'),
  book('Northanger Abbey', 1817, ['Novel of manners', 'Gothic fiction'], 'A reader of Gothic novels visits an abbey and expects the worst.'),
  book('Frankenstein', 1818, ['Gothic fiction', 'Science fiction'], 'A student makes a living being and abandons it.'),
  book('The Last Man', 1826, ['Science fiction'], 'A plague ends humankind late in the twenty-first century.'),
  book('The Narrative of Arthur Gordon Pym of Nantucket', 1838, ['Gothic fiction'], 'A stowaway sails further and further south.'),
  book('Jane Eyre', 1847, ['Gothic fiction'], 'A governess finds out what Thornfield Hall is hiding.'),
  book('Wuthering Heights', 1847, ['Gothic fiction'], 'Two families on the Yorkshire moors, and Heathcliff between them.'),
  book('Strange Case of Dr Jekyll and Mr Hyde', 1886, ['Gothic fiction', 'Science fiction'], 'A London lawyer looks into a friend’s odd will.'),
  book('A Study in Scarlet', 1887, ['Detective fiction'], 'Holmes and Watson meet and take rooms in Baker Street.', ['Sherlock Holmes', 1]),
  book('The Sign of the Four', 1890, ['Detective fiction'], 'A missing father, a yearly pearl and a stolen treasure.', ['Sherlock Holmes', 2]),
  book('Dracula', 1897, ['Gothic fiction'], 'Letters and diaries follow a count from Transylvania to Whitby.'),
  book('The Hound of the Baskervilles', 1902, ['Detective fiction', 'Gothic fiction'], 'A family curse on Dartmoor.', ['Sherlock Holmes', 3]),

  author('Ann Radcliffe', '1764-07-09', '1823-02-07', 'English novelist who made the Gothic novel popular.', ['The Mysteries of Udolpho'], ['Jane Austen']),
  author('Jane Austen', '1775-12-16', '1817-07-18', 'English novelist of the landed gentry.', ['Sense and Sensibility', 'Pride and Prejudice', 'Emma', 'Northanger Abbey']),
  author('Mary Shelley', '1797-08-30', '1851-02-01', 'English novelist, daughter of Mary Wollstonecraft and William Godwin.', ['Frankenstein', 'The Last Man']),
  author('Edgar Allan Poe', '1809-01-19', '1849-10-07', 'American writer of tales and poems, and an inventor of the detective story.', ['The Narrative of Arthur Gordon Pym of Nantucket'], ['Arthur Conan Doyle']),
  author('Charlotte Brontë', '1816-04-21', '1855-03-31', 'English novelist, the eldest of the three Brontë sisters who published.', ['Jane Eyre']),
  author('Emily Brontë', '1818-07-30', '1848-12-19', 'English novelist and poet. Wuthering Heights is her only novel.', ['Wuthering Heights']),
  author('Bram Stoker', '1847-11-08', '1912-04-20', 'Irish writer and manager of the Lyceum Theatre in London.', ['Dracula']),
  author('Robert Louis Stevenson', '1850-11-13', '1894-12-03', 'Scottish novelist, essayist and travel writer.', ['Strange Case of Dr Jekyll and Mr Hyde']),
  author('Arthur Conan Doyle', '1859-05-22', '1930-07-07', 'Scottish writer and physician.', ['A Study in Scarlet', 'The Sign of the Four', 'The Hound of the Baskervilles']),
];
