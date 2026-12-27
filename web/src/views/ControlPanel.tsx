// Control panel (catalogue G-08): start = Nouveau, breadcrumbs, gear; middle = search or selection bar;
// end = pager + view switcher.
// Customer screens on a computer (controlpanel.css): the title, the tools and Nouveau are one row. A list and the
// record views then pass Nouveau and the gear as `actions`, so they are read and tabbed in the order they are seen.
import type { ReactNode } from 'react';
import { useMediaQuery } from '../styles/useMediaQuery';
import { PlusIcon } from './icons';
import { showStubs } from './replica';
import './controlpanel.css';

/** Audit M6: the words of every "Nouveau" button, after the same "+". */
export function NewLabel({ children }: { children: ReactNode }) {
  return <>{!showStubs() && <PlusIcon className="o-list-create-icon" />}{children}</>;
}

// `create` is for a page with its own search: the create button, placed as `actions` on a computer, else first in start.
export function ControlPanel({ start, middle, end, actions: given, create }: { start: ReactNode; middle?: ReactNode; end?: ReactNode; actions?: ReactNode; create?: ReactNode }) {
  const phone = useMediaQuery('(width < 48em)');
  const first = phone || showStubs();
  const actions = given ?? (create !== undefined && !first ? create : undefined);
  return (
    <div className="o-cp" data-row={(actions !== undefined && middle !== undefined) || undefined}>
      <div className="o-cp__start">{first && create}{start}</div>
      <div className="o-cp__middle">{middle}</div>
      <div className="o-cp__end">{end}</div>
      {actions !== undefined && <div className="o-cp__actions">{actions}</div>}
    </div>
  );
}
