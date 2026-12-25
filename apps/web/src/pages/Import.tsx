/** /import: a CSV file into the graph itself, for people who may publish. */
import { FileUp } from 'lucide-react';
import { ApiError } from '../api';
import { useMayEdit } from '../components/EditFact';
import type { BatchResult, PreviewRow } from '../crm/client';
import { Import } from '../crm/Import';
import { plural } from '../lib/format';
import { clearCache, useApi } from '../lib/hooks';
import { useSession } from '../lib/session';
import { ButtonLink, EmptyState } from '../ui';

/** Made here, so that sending the first rows again after a lost answer adds to the same import. */
const newId = () => `import-${Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('')}`;

export function GraphImportPage() {
  const client = useApi();
  const { card, refresh } = useSession();
  const may = useMayEdit();
  if (!card) return <div aria-busy="true" />;
  if (may !== 'publish')
    return (
      <EmptyState title="Only editors can import a file" icon={<FileUp />} action={<ButtonLink to="/">Go home</ButtonLink>}>
        An owner of this graph can make you one.
      </EmptyState>
    );
  const changed = () => {
    clearCache();
    refresh();
  };
  return (
    <Import
      to={{
        pipelines: [],
        fields: [],
        canAddFields: false,
        publishes: true,
        preview: ({ pipeline_id: _, ...spec }, rows) => client.request<{ rows: PreviewRow[] }>('POST', '/v0/imports/preview', { body: { ...spec, rows } }),
        start: async () => ({ id: newId() }),
        rows: (id, { pipeline_id: _, ...spec }, offset, rows, decisions) => client.request<BatchResult>('POST', `/v0/imports/${id}/rows`, { body: { ...spec, offset, rows, decisions } }),
        finish: async () => changed(),
        undo: async (id) => {
          const { kept = 0 } = await client.undo(id).catch((e: unknown) => {
            // Nothing was new in the file, so there is no change to take back.
            if (e instanceof ApiError && e.status === 404) return { kept: 0 };
            throw e;
          });
          changed();
          return { kept };
        },
        keptText: (n) => `${plural(n, 'fact')} stayed, because someone has worked on those entries since.`,
        seeAt: (kind) => `/t/${kind}`,
      }}
    />
  );
}
