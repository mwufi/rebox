/** The places a question leaves open, as controls. */
import type { QuestionInput } from '../api';
import type { Values } from '../lib/explore';
import { oneKind } from '../lib/format';
import { heldBy } from '../lib/questions';
import { Input, Select } from '../ui';
import { EntityPicker } from './EntityPicker';
import { Field } from './ExploreFilters';
import '../styles/explore.css';

const SIZE = { entry: 'wide', choice: '', text: 'wide', year: 'year' };

function Control({ input, value, bad, change }: { input: QuestionInput; value: string; bad: boolean; change: (value: string) => void }) {
  const { label } = input;
  switch (input.type) {
    case 'entry': {
      const kinds = input.kinds.map(oneKind);
      return <EntityPicker label={label} kind={input.kinds} value={value} placeholder={kinds.length > 3 ? 'Find an entry' : `Find ${kinds.join(' or ')}`} onChange={change} />;
    }
    case 'choice':
      return <Select label={label} value={value || null} placeholder="Choose" options={input.options.map((o) => ({ value: o.value, label: o.label ?? o.value }))} onChange={change} />;
    case 'text':
      return <Input aria-label={label} aria-invalid={bad || undefined} maxLength={200} value={value} onChange={(e) => change(e.target.value)} />;
    case 'year':
      return <Input aria-label={label} aria-invalid={bad || undefined} inputMode="numeric" maxLength={4} placeholder="Year" value={value} onChange={(e) => change(e.target.value.replace(/\D/g, ''))} />;
  }
}

export function QuestionInputs({ inputs, given, problems, change }: { inputs: QuestionInput[]; given: Values; problems: ReadonlyMap<string, string>; change: (values: Values) => void }) {
  return (
    <>
      {inputs.map((input) => (
        <Field key={input.id} label={input.label} size={SIZE[input.type]}>
          <Control input={input} value={heldBy(input, given)} bad={problems.has(input.id)} change={(value) => change({ [input.id]: value })} />
          {input.help && <small className="explore-help">{input.help}</small>}
          {problems.has(input.id) && (
            <small className="field-error" role="alert">
              This {problems.get(input.id)}.
            </small>
          )}
        </Field>
      ))}
    </>
  );
}
