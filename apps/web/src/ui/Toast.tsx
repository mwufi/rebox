import { Toast as Base } from '@base-ui/react/toast';
import { X } from 'lucide-react';

const manager = Base.createToastManager();

export interface ToastOptions {
  tone?: 'error';
  action?: { label: string; onClick: () => void };
}

/** Says what just happened, from anywhere: `toast('Copied')`. */
export function toast(message: string, { tone, action }: ToastOptions = {}): void {
  const id: string = manager.add({
    title: message,
    type: tone,
    timeout: tone === 'error' || action ? 8000 : 4000,
    ...(tone === 'error' ? { priority: 'high' as const } : {}),
    ...(action ? { actionProps: { children: action.label, onClick: () => (manager.close(id), action.onClick()) } } : {}),
  });
}

function List() {
  const { toasts } = Base.useToastManager();
  return (
    <>
      {toasts.map((t) => (
        <Base.Root key={t.id} toast={t} className="toast" data-tone={t.type}>
          <Base.Title className="toast-text" />
          {t.actionProps && <Base.Action className="toast-action" />}
          <Base.Close className="toast-close" aria-label="Dismiss">
            <X size={14} />
          </Base.Close>
        </Base.Root>
      ))}
    </>
  );
}

export function Toaster() {
  return (
    <Base.Provider toastManager={manager} limit={3}>
      <Base.Portal>
        <Base.Viewport className="toasts">
          <List />
        </Base.Viewport>
      </Base.Portal>
    </Base.Provider>
  );
}
