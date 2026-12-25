import { useTitle } from '../lib/hooks';
import { EmptyState, PageHeader } from '../ui';

export function SettingsPage() {
  useTitle('Settings');
  return (
    <>
      <PageHeader title="Settings" />
      <EmptyState title="Nothing to set yet" />
    </>
  );
}
