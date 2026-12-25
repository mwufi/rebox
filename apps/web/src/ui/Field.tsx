import { Checkbox as BaseCheckbox } from '@base-ui/react/checkbox';
import { Select as BaseSelect } from '@base-ui/react/select';
import { Check, ChevronDown, Minus, Star } from 'lucide-react';
import { forwardRef, useId, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from 'react';

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  icon?: ReactNode;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input({ icon, className, ...rest }, ref) {
  const input = <input ref={ref} className={`field ${className ?? ''}`} {...rest} />;
  if (!icon) return input;
  return (
    <span className="field-with-icon">
      {icon}
      {input}
    </span>
  );
});

export const TextArea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function TextArea({ className, ...rest }, ref) {
  return <textarea ref={ref} className={`field area ${className ?? ''}`} {...rest} />;
});

/** A label above one control, with an optional error under it. */
export function Labeled({ label, error, children }: { label: ReactNode; error?: ReactNode; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="labeled">
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export interface SelectOption {
  value: string;
  label: ReactNode;
}

export function Select({
  value,
  onChange,
  options,
  label,
  placeholder,
  size,
  disabled,
  id,
  next,
}: {
  value: string | null;
  onChange: (value: string) => void;
  options: SelectOption[];
  label: string;
  placeholder?: string;
  size?: 'sm';
  disabled?: boolean;
  id?: string;
  /** Where the keyboard goes once the menu closes; the select itself when left out or null. */
  next?: () => HTMLElement | null | undefined;
}) {
  return (
    <BaseSelect.Root value={value} onValueChange={(v) => v !== null && onChange(v)} items={options} disabled={disabled}>
      <BaseSelect.Trigger className={`select${size === 'sm' ? ' sm' : ''}`} aria-label={label} id={id}>
        <BaseSelect.Value placeholder={placeholder} />
        <BaseSelect.Icon className="select-icon">
          <ChevronDown size={14} />
        </BaseSelect.Icon>
      </BaseSelect.Trigger>
      <BaseSelect.Portal>
        <BaseSelect.Positioner className="layer" sideOffset={4} alignItemWithTrigger={false}>
          <BaseSelect.Popup className="menu select-menu" finalFocus={next && (() => next() ?? true)}>
            {options.map((o) => (
              <BaseSelect.Item key={o.value} value={o.value} className="menu-item">
                <BaseSelect.ItemText className="menu-label">{o.label}</BaseSelect.ItemText>
                <BaseSelect.ItemIndicator>
                  <Check size={14} />
                </BaseSelect.ItemIndicator>
              </BaseSelect.Item>
            ))}
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}

const STARS = [1, 2, 3, 4, 5];

/** One to five stars. With `onChange` each is a button, and the one that is the rating takes it off. */
export function Rating({ value, label, onChange }: { value: number | null; label: string; onChange?: (value: number | null) => void }) {
  const star = (n: number) => <Star key={n} size={14} data-on={n <= (value ?? 0) || undefined} aria-hidden />;
  if (!onChange) {
    return (
      <span className="rating" role="img" aria-label={`${label}: ${value ?? 0} of 5`}>
        {STARS.map(star)}
      </span>
    );
  }
  return (
    <span className="rating" role="group" aria-label={label}>
      {STARS.map((n) => (
        <button key={n} type="button" aria-label={`${n} of 5`} aria-pressed={n === value} onClick={() => onChange(n === value ? null : n)}>
          {star(n)}
        </button>
      ))}
    </span>
  );
}

export function Checkbox({ checked, onChange, label, disabled, tabIndex }: { checked: boolean | 'some'; onChange: (checked: boolean) => void; label: string; disabled?: boolean; tabIndex?: number }) {
  return (
    <BaseCheckbox.Root className="checkbox" checked={checked === true} indeterminate={checked === 'some'} disabled={disabled} tabIndex={tabIndex} aria-label={label} onCheckedChange={(c) => onChange(c)}>
      <BaseCheckbox.Indicator className="checkbox-mark">{checked === 'some' ? <Minus size={12} strokeWidth={3} /> : <Check size={12} strokeWidth={3} />}</BaseCheckbox.Indicator>
    </BaseCheckbox.Root>
  );
}
