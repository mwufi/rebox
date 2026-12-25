/** Starting points for a space. Each is plain input for createField and createPipeline. */
const opts = (...labels: string[]) => {
  const colors = ['blue', 'teal', 'green', 'amber', 'orange', 'red', 'violet', 'pink', 'slate'];
  return labels.map((label, i) => ({ label, color: colors[i % colors.length]! }));
};
const stage = (name: string, color: string, type: 'open' | 'won' | 'lost' = 'open') => ({ name, color, type });

interface TemplateField {
  name: string;
  type: string;
  options?: { label: string; color: string }[];
  target_kind?: string;
  inverse_name?: string;
}

export interface Template {
  id: string;
  name: string;
  description: string;
  /** Kinds a graph must have for the template to make sense. */
  kinds: string[];
  fields: (TemplateField & { kind: string })[];
  pipelines: { name: string; kind: string; stages: ReturnType<typeof stage>[]; fields: TemplateField[] }[];
}

const ROUNDS = opts('Pre-seed', 'Seed', 'Series A', 'Series B', 'Series C+');

export const TEMPLATES: readonly Template[] = [
  {
    id: 'deal-flow',
    name: 'Deal flow',
    description: 'Companies you may invest in, from first look to signed.',
    kinds: ['company', 'person'],
    fields: [
      { kind: 'company', name: 'Sector', type: 'multi_select', options: opts('AI', 'Infrastructure', 'Fintech', 'Health', 'Consumer', 'Bio', 'Defense', 'Games') },
      { kind: 'person', name: 'Role with us', type: 'select', options: opts('Founder', 'Co-investor', 'Expert', 'Candidate') },
    ],
    pipelines: [
      {
        name: 'Deals',
        kind: 'company',
        stages: [
          stage('Sourced', 'slate'),
          stage('First meeting', 'blue'),
          stage('Diligence', 'violet'),
          stage('Partner meeting', 'orange'),
          stage('Term sheet', 'amber'),
          stage('Invested', 'green', 'won'),
          stage('Passed', 'red', 'lost'),
        ],
        fields: [
          { name: 'Round', type: 'select', options: ROUNDS },
          { name: 'Raising', type: 'currency' },
          { name: 'Valuation', type: 'currency' },
          { name: 'Referred by', type: 'entry', target_kind: 'person', inverse_name: 'Deals referred' },
          { name: 'Deck', type: 'url' },
          { name: 'Reason passed', type: 'text' },
        ],
      },
    ],
  },
  {
    id: 'fundraising',
    name: 'Fundraising',
    description: 'Investors you are talking to for your own round.',
    kinds: ['person'],
    fields: [{ kind: 'person', name: 'Check size', type: 'currency' }],
    pipelines: [
      {
        name: 'Raise',
        kind: 'person',
        stages: [
          stage('To contact', 'slate'),
          stage('Intro asked', 'blue'),
          stage('Meeting', 'violet'),
          stage('Partner meeting', 'orange'),
          stage('Committed', 'green', 'won'),
          stage('Declined', 'red', 'lost'),
        ],
        fields: [
          { name: 'Intro by', type: 'entry', target_kind: 'person', inverse_name: 'Intros made' },
          { name: 'Next step', type: 'text' },
        ],
      },
    ],
  },
  {
    id: 'hiring',
    name: 'Hiring',
    description: 'Candidates for open roles.',
    kinds: ['person'],
    fields: [],
    pipelines: [
      {
        name: 'Candidates',
        kind: 'person',
        stages: [
          stage('Sourced', 'slate'),
          stage('Contacted', 'blue'),
          stage('Interview', 'violet'),
          stage('Offer', 'amber'),
          stage('Hired', 'green', 'won'),
          stage('Not now', 'red', 'lost'),
        ],
        fields: [
          { name: 'Role', type: 'text' },
          { name: 'Referred by', type: 'entry', target_kind: 'person', inverse_name: 'Candidates referred' },
        ],
      },
    ],
  },
  {
    id: 'people',
    name: 'People I know',
    description: 'Keep in touch with people, without a pipeline.',
    kinds: ['person'],
    fields: [
      { kind: 'person', name: 'How we met', type: 'text' },
      { kind: 'person', name: 'Keep in touch', type: 'select', options: opts('Monthly', 'Quarterly', 'Yearly') },
      { kind: 'person', name: 'Birthday', type: 'date' },
    ],
    pipelines: [],
  },
];
