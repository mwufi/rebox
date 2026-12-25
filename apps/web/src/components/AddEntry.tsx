/** Adding an entry from anywhere: the frame holds the one dialog, and a page or menu asks for it. */
import { createContext, useContext, useMemo } from 'react';
import { useAddTo, useNamedKinds, type Asked } from './EditFact';

export const AddContext = createContext<(asked: Asked) => void>(() => {});

/** Null for someone who may not add to this graph. */
export function useAddEntry(): { kinds: string[]; add: (asked?: Asked) => void } | null {
  const open = useContext(AddContext);
  const kinds = useNamedKinds();
  const may = useAddTo().length > 0;
  return useMemo(() => (may && kinds.length ? { kinds, add: (asked = {}) => open(kinds.length === 1 ? { kind: kinds[0], ...asked } : asked) } : null), [may, kinds, open]);
}
