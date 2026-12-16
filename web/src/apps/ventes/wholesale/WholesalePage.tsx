import type { ReactNode } from 'react';
import { Breadcrumbs, useAction } from '../../../shell/ActionPage';
import { ControlPanel } from '../../../views/ControlPanel';
import '../../../views/bureau/bureau.css';
import './wholesale-page.css';

/** One scroll container, including on a short landscape screen. */
export function WholesalePage({ children }: { children: ReactNode }) {
  const a = useAction();
  return (
    <div className="o-view" data-bureau="wholesale">
      <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} />
      <div className="o-content">
        <div className="mo-ws">{children}</div>
      </div>
    </div>
  );
}

export function SectionTitle({ icon, title, count }: { icon: ReactNode; title: string; count?: number }) {
  return (
    <h2 className="mo-ws-title">
      {icon}
      {title}
      {count !== undefined && <span>{count}</span>}
    </h2>
  );
}
