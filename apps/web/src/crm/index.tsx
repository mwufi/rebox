/** The team workspace: pipelines, notes and tasks kept next to a graph. Each piece renders nothing until a workspace exists. */
import type { EntityRef } from '../api';

/** Pipelines and tasks in the sidebar. */
export function CrmNav() {
  return null;
}

/** The team's fields, notes and tasks on an entry's page. */
export function CrmEntryPanel(_: { entity: EntityRef }) {
  return null;
}

/** The button that puts an entry into a pipeline. */
export function AddToWorkspace(_: { entity: EntityRef }) {
  return null;
}
