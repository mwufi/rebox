import { useState } from 'react';
import { useApi } from '../../lib/hooks';
import { serverHref } from '../../lib/servers';
import { useSession } from '../../lib/session';
import { sentence } from '../../lib/signin';
import { useStats } from '../../lib/stats';
import { Button, toast } from '../../ui';

/** Shown while the graph still holds entries that came with its template. */
export function SampleEntries() {
  const client = useApi();
  const { server } = useSession();
  const stats = useStats();
  const [busy, setBusy] = useState(false);
  if (!stats.data?.layers.some((l) => l.id === 'public/sample' && l.claims > 0)) return null;

  const remove = async () => {
    setBusy(true);
    try {
      await client.removeSample();
      // A full load, so no page or count still holds them.
      window.location.assign(serverHref(server.key));
    } catch (err) {
      toast(sentence(err), { tone: 'error' });
      setBusy(false);
    }
  };

  return (
    <div className="settings-body">
      <section>
        <h2>Sample entries</h2>
        <p className="muted">They came with the template. Any that somebody has added to will stay.</p>
        <Button disabled={busy} onClick={() => void remove()}>
          Remove sample entries
        </Button>
      </section>
    </div>
  );
}
