import { toast } from '../ui';
import type { CrmClient } from './client';
import { attempt } from './space';

/** Takes cards off a pipeline and offers to put them back, with their note and everything else on them. */
export async function takeOff(crm: Pick<CrmClient, 'removeCards' | 'restoreCards'>, ids: string[], what: string, pipeline: string): Promise<boolean> {
  const done = await attempt(() => crm.removeCards(ids));
  if (!done) return false;
  const undo = async () => {
    const back = await attempt(() => crm.restoreCards(ids));
    if (back?.already) toast(back.restored ? `${back.restored} put back. The rest had been added again.` : `Already back on ${pipeline}`);
  };
  toast(`${what} taken off ${pipeline}`, done.restorable ? { action: { label: 'Undo', onClick: () => void undo() } } : {});
  return true;
}
