/** /settings: your account, and for an owner the graph and the people in it. */
import { useNavigate, useParams } from 'react-router-dom';
import { SignIn } from '../components/SignIn';
import { useTitle } from '../lib/hooks';
import { useSession } from '../lib/session';
import { EmptyState, PageHeader, Tabs, type Tab } from '../ui';
import { AccountSettings } from './settings/Account';
import { AssistantSettings } from './settings/Assistants';
import { FieldSettings } from './settings/Fields';
import { GraphSettingsForm } from './settings/Graph';
import { PeopleSettings } from './settings/People';
import { SampleEntries } from './settings/Sample';
import { SecurityLog } from './settings/SecurityLog';

export function SettingsPage() {
  useTitle('Settings');
  const { tab } = useParams();
  const navigate = useNavigate();
  const { card, loading } = useSession();
  if (loading) return <PageHeader title="Settings" />;
  const you = card?.you;
  const tabs: Tab[] = [
    ...(you?.role === 'user'
      ? [
          { id: 'you', label: 'You', content: <AccountSettings /> },
          { id: 'assistants', label: 'Assistants', content: <AssistantSettings /> },
        ]
      : []),
    ...(you?.can?.manage
      ? [
          { id: 'graph', label: 'Graph', content: <><GraphSettingsForm /><SampleEntries /></> },
          { id: 'people', label: 'People', content: <PeopleSettings /> },
        ]
      : []),
    ...(you?.can?.manage ? [{ id: 'security', label: 'Security log', content: <SecurityLog /> }] : []),
    ...(you?.can?.vocabulary ? [{ id: 'fields', label: 'Kinds and fields', content: <FieldSettings /> }] : []),
  ];
  if (!tabs.length)
    return (
      <>
        <PageHeader title="Settings" />
        <EmptyState title="Sign in to change your settings" action={<SignIn />} />
      </>
    );
  const current = tabs.find((t) => t.id === tab) ?? tabs[0]!;
  return (
    <>
      <PageHeader title="Settings" />
      <div className="wrap settings">
        <Tabs label="Settings" tabs={tabs.map((t) => (t === current ? t : { ...t, content: null }))} value={current.id} onChange={(id) => navigate(`/settings/${id}`)} />
      </div>
    </>
  );
}
