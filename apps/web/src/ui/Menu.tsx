import { Menu as Base } from '@base-ui/react/menu';
import { Check } from 'lucide-react';
import type { ReactElement, ReactNode } from 'react';
import { Link } from 'react-router-dom';

export type MenuItem =
  | 'separator'
  | { heading: string }
  | {
      label: ReactNode;
      icon?: ReactNode;
      /** Shown at the right: a shortcut, a count. */
      hint?: ReactNode;
      onSelect?: () => void;
      /** A page in this graph. */
      to?: string;
      /** Any other address. */
      href?: string;
      checked?: boolean;
      danger?: boolean;
      disabled?: boolean;
    };

export interface MenuProps {
  /** The element that opens the menu; it must take a ref. */
  trigger: ReactElement;
  items: MenuItem[];
  label?: string;
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'bottom' | 'left' | 'right';
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

function Row({ item }: { item: Exclude<MenuItem, 'separator' | { heading: string }> }) {
  const body = (
    <>
      {item.icon !== undefined && <span className="menu-icon">{item.icon}</span>}
      <span className="menu-label">{item.label}</span>
      {item.hint !== undefined && <span className="menu-hint">{item.hint}</span>}
      {item.checked && <Check size={14} aria-hidden />}
    </>
  );
  const className = `menu-item${item.danger ? ' danger' : ''}`;
  if (item.to !== undefined) return <Base.LinkItem className={className} closeOnClick render={<Link to={item.to} />}>{body}</Base.LinkItem>;
  if (item.href !== undefined) return <Base.LinkItem className={className} closeOnClick href={item.href}>{body}</Base.LinkItem>;
  if (item.checked !== undefined)
    return (
      <Base.CheckboxItem className={className} checked={item.checked} disabled={item.disabled} onCheckedChange={() => item.onSelect?.()}>
        {body}
      </Base.CheckboxItem>
    );
  return (
    <Base.Item className={className} disabled={item.disabled} onClick={item.onSelect}>
      {body}
    </Base.Item>
  );
}

export function Menu({ trigger, items, label, align = 'start', side = 'bottom', open, onOpenChange }: MenuProps) {
  return (
    <Base.Root open={open} onOpenChange={onOpenChange}>
      <Base.Trigger render={trigger} />
      <Base.Portal>
        <Base.Positioner className="layer" sideOffset={4} align={align} side={side}>
          <Base.Popup className="menu" aria-label={label}>
            {items.map((item, i) =>
              item === 'separator' ? (
                <Base.Separator key={i} className="menu-sep" />
              ) : 'heading' in item ? (
                <div key={i} className="menu-heading">
                  {item.heading}
                </div>
              ) : (
                <Row key={i} item={item} />
              ),
            )}
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}
