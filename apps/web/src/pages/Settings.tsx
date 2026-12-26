/** /settings: your account, and for an owner the graph and the people in it. */
import { useNavigate, useParams } from 'react-router-dom';
import { SignIn } from '../components/SignIn';
import { useTitle } from '../lib/hooks';
import { useLoad } from '../lib/load';
import { useSession } from '../lib/session';
import { EmptyState, PageHeader, Tabs, type Tab } from '../ui';
import { AccountSettings } from './settings/Account';
import { AppSettings } from './settings/Apps';
import { AssistantSettings } from './settings/Assistants';
import { CalendarSettings } from './settings/Calendar';
import { FieldSettings } from './settings/Fields';
import { GraphSettingsForm } from './settings/Graph';
import { PeopleSettings } from './settings/People';
import { PublicGraphSettings } from './settings/PublicGraphs';
import { QuestionSettings } from './settings/Questions';
import { SampleEntries } from './settings/Sample';
import { SecurityLog } from './settings/SecurityLog';

export function SettingsPage() {
  useTitle('Settings');
  const { tab } = useParams();
  const navigate = useNavigate();
  const { card, loading } = useSession();
  // An older server has none, and then there is no tab.
  const held = useLoad((c, signal) => c.connections({ signal }));
  const followed = useLoad((c, signal) => c.upstreams({ signal }));
  if (loading) return <PageHeader title="Settings" />;
  const you = card?.you;
  const tabs: Tab[] = [
    ...(you?.role === 'user' ? [{ id: 'you', label: 'You', content: <AccountSettings /> }] : []),
    ...(held.data && you?.role === 'user' && !you.seeing && (you.can?.team || held.data.connections.length)
      ? [{ id: 'calendar', label: 'Calendar', content: <CalendarSettings connections={held.data.connections} canShare={!!you.can?.team} reload={held.reload} /> }]
      : []),
    ...(you?.role === 'user' ? [{ id: 'assistants', label: 'Assistants', content: <AssistantSettings /> }, { id: 'apps', label: 'Apps', content: <AppSettings /> }] : []),
    ...(you?.can?.manage
      ? [
          { id: 'graph', label: 'Graph', content: <><GraphSettingsForm /><SampleEntries /></> },
          { id: 'people', label: 'People', content: <PeopleSettings /> },
        ]
      : []),
    ...(followed.data && !you?.seeing && (you?.can?.manage || (you?.can?.team && followed.data.upstreams.length))
      ? [{ id: 'public', label: 'Public graphs', content: <PublicGraphSettings upstreams={followed.data.upstreams} reload={followed.reload} /> }]
      : []),
    ...(you?.can?.manage ? [{ id: 'security', label: 'Security log', content: <SecurityLog /> }] : []),
    ...(you?.can?.vocabulary ? [{ id: 'fields', label: 'Kinds and fields', content: <FieldSettings /> }, { id: 'questions', label: 'Questions', content: <QuestionSettings /> }] : []),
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
