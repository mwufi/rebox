/** In the sidebar: the pipelines and tasks of each space in use, or one way to start. */
import { CircleCheck, Kanban, List, Plus, Settings } from 'lucide-react';
import { NavLink } from 'react-router-dom';
import { SpaceIcon } from '../ui';
import { ready, SPACE_NAME, spacePath, useSpace, useSpaces, type ReadySpace } from './space';

const inUse = (s: ReadySpace) => s.pipelines.length > 0 || s.fields.length > 0 || s.has_tasks;

function StartLink({ space, label = 'Start a pipeline' }: { space: ReadySpace; label?: string }) {
  return (
    <NavLink to={spacePath(space.id)} end className="side-item">
      <Plus size={16} aria-hidden />
      {label}
    </NavLink>
  );
}

function SpaceNav({ space }: { space: ReadySpace }) {
  const { id } = space;
  return (
    <div className="side-group" role="group" aria-label={SPACE_NAME[id]}>
      <div className="side-heading">
        <SpaceIcon space={id} size={13} />
        {SPACE_NAME[id]}
      </div>
      {space.pipelines.map((p) => (
        <NavLink key={p.id} to={spacePath(id, `/p/${p.id}`)} className="side-item">
          {p.layout === 'list' ? <List size={16} aria-hidden /> : <Kanban size={16} aria-hidden />}
          <span className="side-label">{p.name}</span>
          <span className="side-hint">{p.cards ? p.cards.toLocaleString('en-US') : ''}</span>
        </NavLink>
      ))}
      {space.pipelines.length === 0 && space.can_manage && <StartLink space={space} />}
      <NavLink to={spacePath(id, '/tasks')} className="side-item">
        <CircleCheck size={16} aria-hidden />
        Tasks
      </NavLink>
      <NavLink to={spacePath(id, '/settings')} className="side-item">
        <Settings size={16} aria-hidden />
        Fields and data
      </NavLink>
    </div>
  );
}

export function CrmNav() {
  const allowed = useSpaces();
  const spaces = [useSpace('team', allowed.includes('team')), useSpace('me', allowed.includes('me'))].filter((s) => allowed.includes(s.id));
  // Wait for both, so that "Start a pipeline" does not flash by.
  if (spaces.some((s) => !ready(s) && !s.error)) return null;
  const here = spaces.filter(ready);
  const used = here.filter(inUse);
  const start = here.find((s) => s.can_manage && !inUse(s) && (s.id === 'team' || used.length === 0));
  return (
    <>
      {used.map((s) => (
        <SpaceNav key={s.id} space={s} />
      ))}
      {start && (
        <div className="side-group">
          <StartLink space={start} label={used.length ? 'Start a team pipeline' : undefined} />
        </div>
      )}
    </>
  );
}
