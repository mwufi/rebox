import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Link, type LinkProps } from 'react-router-dom';
import { Tooltip } from './Tooltip';

type Variant = 'default' | 'primary' | 'ghost' | 'danger' | 'frame';
type Size = 'sm' | 'md' | 'lg';

interface Look {
  variant?: Variant;
  size?: Size;
  icon?: ReactNode;
}

const cls = (variant: Variant, size: Size, extra?: string) =>
  ['btn', variant !== 'default' && variant, size !== 'md' && size, extra].filter(Boolean).join(' ');

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, Look {}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'default', size = 'md', icon, className, children, type = 'button', ...rest },
  ref,
) {
  return (
    <button ref={ref} type={type} className={cls(variant, size, className)} {...rest}>
      {icon}
      {children}
    </button>
  );
});

export function ButtonLink({ variant = 'default', size = 'md', icon, className, children, ...rest }: LinkProps & Look) {
  return (
    <Link className={cls(variant, size, className)} {...rest}>
      {icon}
      {children}
    </Link>
  );
}

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> {
  /** Read out, and shown as the tooltip. */
  label: string;
  icon: ReactNode;
  variant?: 'ghost' | 'frame' | 'default';
  size?: 'sm' | 'md';
  tooltip?: boolean;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, icon, variant = 'ghost', size = 'md', className, tooltip = true, type = 'button', ...rest },
  ref,
) {
  const button = (
    <button ref={ref} type={type} aria-label={label} className={['icon-btn', variant !== 'ghost' && variant, size === 'sm' && 'sm', className].filter(Boolean).join(' ')} {...rest}>
      {icon}
    </button>
  );
  return tooltip ? <Tooltip label={label}>{button}</Tooltip> : button;
});
