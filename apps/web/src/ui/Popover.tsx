import { Popover as Base } from '@base-ui/react/popover';
import { useState, type ReactElement, type ReactNode, type RefObject } from 'react';

export interface PopoverProps {
  trigger?: ReactElement;
  label: string;
  children: ReactNode | ((close: () => void) => ReactNode);
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'bottom' | 'left' | 'right';
  /** Position against another element than the trigger. */
  anchor?: Element | null | RefObject<Element | null>;
  sideOffset?: number;
  className?: string;
  width?: number;
}

/** A floating panel tied to a button. Focus moves in, Escape and an outside click close it. */
export function Popover({ trigger, label, children, open: given, onOpenChange, align = 'start', side = 'bottom', anchor, sideOffset = 6, className, width }: PopoverProps) {
  const [own, setOwn] = useState(false);
  const open = given ?? own;
  const setOpen = (o: boolean) => {
    setOwn(o);
    onOpenChange?.(o);
  };
  return (
    <Base.Root open={open} onOpenChange={setOpen}>
      {trigger && <Base.Trigger render={trigger} />}
      <Base.Portal>
        <Base.Positioner className="layer" sideOffset={sideOffset} align={align} side={side} anchor={anchor ?? undefined} collisionPadding={8}>
          <Base.Popup className={`popover ${className ?? ''}`} aria-label={label} style={width ? { width } : undefined}>
            {typeof children === 'function' ? children(() => setOpen(false)) : children}
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}
