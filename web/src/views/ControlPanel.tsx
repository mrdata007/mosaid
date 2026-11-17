// Control panel (catalogue G-08): start = Nouveau, breadcrumbs, gear; middle = search or selection bar;
// end = pager + view switcher.
import type { ReactNode } from 'react';

export function ControlPanel({ start, middle, end }: { start: ReactNode; middle?: ReactNode; end?: ReactNode }) {
  return (
    <div className="o-cp">
      <div className="o-cp__start">{start}</div>
      <div className="o-cp__middle">{middle}</div>
      <div className="o-cp__end">{end}</div>
    </div>
  );
}
