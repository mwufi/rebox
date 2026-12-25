import type { ReactNode } from 'react';

/** The strip at the top of a page: what it is, and what can be done with it. */
export function PageHeader({ title, icon, count, actions, children }: { title: ReactNode; icon?: ReactNode; count?: ReactNode; actions?: ReactNode; children?: ReactNode }) {
  return (
    <header className="page-header">
      <div className="page-header-row">
        {icon}
        <h1>{title}</h1>
        {count !== undefined && <span className="page-count">{count}</span>}
        {actions && <div className="page-actions">{actions}</div>}
      </div>
      {children}
    </header>
  );
}

export function EmptyState({ title, icon, children, action }: { title: ReactNode; icon?: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty-state">
      {icon && <span className="empty-icon">{icon}</span>}
      <h2>{title}</h2>
      {children && <p>{children}</p>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}
