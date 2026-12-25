/** Each space's pipelines and tasks, in the sidebar. */
import { CircleCheck, Kanban, Plus, Settings } from 'lucide-react';
import { NavLink } from 'react-router-dom';
import type { SpaceId } from './client';
import { ready, SPACE_NAME, spacePath, useSpace, useSpaces } from './space';

function SpaceNav({ id }: { id: SpaceId }) {
  const space = useSpace(id);
  if (!ready(space)) return null;
  const empty = space.pipelines.length === 0 && space.fields.length === 0;
  return (
    <div className="side-group" role="group" aria-label={SPACE_NAME[id]}>
      <div className="side-heading">{SPACE_NAME[id]}</div>
      {empty ? (
        <NavLink to={spacePath(id)} end className="side-item">
          <Plus size={16} aria-hidden />
          Start a pipeline
        </NavLink>
      ) : (
        space.pipelines.map((p) => (
          <NavLink key={p.id} to={spacePath(id, `/p/${p.id}`)} className="side-item">
            <Kanban size={16} aria-hidden />
            <span className="side-label">{p.name}</span>
            <span className="side-hint">{p.cards ? p.cards.toLocaleString('en-US') : ''}</span>
          </NavLink>
        ))
      )}
      <NavLink to={spacePath(id, '/tasks')} className="side-item">
        <CircleCheck size={16} aria-hidden />
        Tasks
      </NavLink>
      {!empty && (
        <NavLink to={spacePath(id, '/settings')} className="side-item">
          <Settings size={16} aria-hidden />
          Fields and data
        </NavLink>
      )}
    </div>
  );
}

export function CrmNav() {
  return (
    <>
      {useSpaces().map((id) => (
        <SpaceNav key={id} id={id} />
      ))}
    </>
  );
}
