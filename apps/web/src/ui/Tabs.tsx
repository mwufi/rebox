import { Tabs as Base } from '@base-ui/react/tabs';
import type { ReactNode } from 'react';

export interface Tab {
  id: string;
  label: ReactNode;
  count?: number | string;
  content?: ReactNode;
}

export function Tabs({ tabs, value, onChange, label, children }: { tabs: Tab[]; value: string; onChange: (id: string) => void; label: string; children?: ReactNode }) {
  return (
    <Base.Root value={value} onValueChange={(v) => onChange(String(v))} className="tabs">
      <div className="tabs-bar">
        <Base.List className="tabs-list" aria-label={label}>
          {tabs.map((t) => (
            <Base.Tab key={t.id} value={t.id} className="tab">
              {t.label}
              {t.count !== undefined && <span className="tab-count">{t.count}</span>}
            </Base.Tab>
          ))}
          <Base.Indicator className="tab-line" />
        </Base.List>
        {children}
      </div>
      {tabs.map((t) => (
        <Base.Panel key={t.id} value={t.id} className="tab-panel">
          {t.content}
        </Base.Panel>
      ))}
    </Base.Root>
  );
}
