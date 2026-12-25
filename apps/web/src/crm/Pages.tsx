/** The pages under /crm/:space. */
import { Lock, Users } from 'lucide-react';
import { Navigate, Route, Routes, useParams } from 'react-router-dom';
import { ButtonLink, EmptyState } from '../ui';
import { PipelinePage } from './Board';
import type { SpaceId } from './client';
import { ImportPage } from './Import';
import { CrmSettingsPage } from './Settings';
import { ready, SpaceProvider, useCrm, useSpace, useSpaces } from './space';
import { StartPage } from './Start';
import { TasksPage } from './Tasks';

function First() {
  const first = useCrm().pipelines[0];
  return first ? <Navigate to={`p/${first.id}`} replace /> : <StartPage />;
}

export default function CrmRoutes() {
  const { space: id } = useParams();
  const mine = useSpaces();
  const allowed = mine.includes(id as SpaceId);
  const space = useSpace(allowed ? (id as SpaceId) : 'me', allowed);
  if (!allowed) {
    return (
      <EmptyState title={id === 'team' ? 'This is for the team' : 'Sign in to keep your own notes'} icon={id === 'team' ? <Users /> : <Lock />} action={<ButtonLink to="/">Go home</ButtonLink>}>
        {id === 'team' ? 'Editors and up share pipelines and notes here. An owner of this graph can make you one.' : 'Pipelines, notes and tasks here belong to your account.'}
      </EmptyState>
    );
  }
  if (!ready(space)) return space.error ? <EmptyState title="This could not load">{space.error.message}</EmptyState> : <div aria-busy="true" />;
  return (
    <SpaceProvider space={space}>
      <Routes>
        <Route index element={<First />} />
        <Route path="start" element={<StartPage />} />
        <Route path="p/:id" element={<PipelinePage />} />
        <Route path="tasks" element={<TasksPage />} />
        <Route path="import" element={<ImportPage />} />
        <Route path="settings" element={<CrmSettingsPage />} />
      </Routes>
    </SpaceProvider>
  );
}
