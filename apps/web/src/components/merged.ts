import type { Client } from '../api';
import { clearCache } from '../lib/hooks';
import { sentence } from '../lib/signin';
import { toast } from '../ui';

/** Says a merge is done, with a way to take it back. */
export function mergedToast(client: Client, away: string[]): void {
  toast('Merged', {
    action: {
      label: 'Undo',
      onClick: () =>
        void Promise.all(away.map((id) => client.split(id))).then(
          () => {
            clearCache();
            toast('Separate again');
          },
          (err: unknown) => toast(sentence(err), { tone: 'error' }),
        ),
    },
  });
}
