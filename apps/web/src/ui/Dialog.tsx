import { Dialog as Base } from '@base-ui/react/dialog';
import { X } from 'lucide-react';
import { useRef, type ReactElement, type ReactNode } from 'react';
import { IconButton } from './Button';

interface Shared {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger?: ReactElement;
  title: ReactNode;
  children: ReactNode;
}

export interface DialogProps extends Shared {
  description?: ReactNode;
  /** Buttons at the bottom right, the main one last. */
  actions?: ReactNode;
  width?: number;
}

export function Dialog({ open, onOpenChange, trigger, title, description, actions, width = 440, children }: DialogProps) {
  return (
    <Base.Root open={open} onOpenChange={(o) => onOpenChange?.(o)}>
      {trigger && <Base.Trigger render={trigger} />}
      <Base.Portal>
        <Base.Backdrop className="backdrop" />
        <Base.Popup className="dialog" style={{ width }}>
          <header className="dialog-head">
            <Base.Title className="dialog-title">{title}</Base.Title>
            <Base.Close render={<IconButton label="Close" icon={<X size={16} />} tooltip={false} />} />
          </header>
          {description && <Base.Description className="dialog-desc">{description}</Base.Description>}
          <div className="dialog-body">{children}</div>
          {actions && <footer className="dialog-actions">{actions}</footer>}
        </Base.Popup>
      </Base.Portal>
    </Base.Root>
  );
}

export interface SidePanelProps extends Shared {
  /** Next to the close button: open as a page, more actions. */
  actions?: ReactNode;
  width?: number;
}

/** A panel over the right edge; the page behind stays usable. Full screen on a phone. */
export function SidePanel({ open, onOpenChange, trigger, title, actions, width = 440, children }: SidePanelProps) {
  const popup = useRef<HTMLDivElement>(null);
  return (
    <Base.Root open={open} onOpenChange={(o) => onOpenChange?.(o)} modal={false} disablePointerDismissal>
      {trigger && <Base.Trigger render={trigger} />}
      <Base.Portal>
        <Base.Popup ref={popup} initialFocus={popup} className="side-panel" style={{ width }}>
          <header className="side-panel-head">
            <Base.Title className="side-panel-title">{title}</Base.Title>
            {actions}
            <Base.Close render={<IconButton label="Close" icon={<X size={16} />} tooltip={false} />} />
          </header>
          <div className="side-panel-body">{children}</div>
        </Base.Popup>
      </Base.Portal>
    </Base.Root>
  );
}
