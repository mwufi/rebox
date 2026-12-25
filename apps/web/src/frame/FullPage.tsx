import type { ReactNode } from 'react';
import { Toaster, TooltipProvider } from '../ui';
import { useGraphColor } from './Frame';

/** A page before the graph itself, such as an invite: the graph's colour around one white sheet. */
export function FullPage({ children }: { children: ReactNode }) {
  useGraphColor();
  return (
    <TooltipProvider>
      <main className="full">
        {children && <div className="full-sheet">{children}</div>}
      </main>
      <Toaster />
    </TooltipProvider>
  );
}
