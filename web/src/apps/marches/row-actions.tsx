import { useState } from 'react';
import { Link } from 'react-router';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { Dropdown } from '../../views/Dropdown';
import { MoreIcon } from '../../views/icons';
import type { LabelKey } from '../registry';
import { mt } from './ui';

type RowAction = {
  label: string;
  description?: string;
  /** false: an ordinary action, not one that removes something. */
  destructive?: boolean;
  disabled?: boolean;
  /** A page of the app, or a file (opened in a new tab), instead of an action. */
  to?: string;
  href?: string;
  onSelect?: () => void;
};

/** The changes to an individual row, behind one "…" button so that they cover no column. Domain dialogs can supply their own confirmation. */
export function RowActions({ name, actions }: { name: string; actions: RowAction[] }) {
  const label = useLabel();
  const [asking, setAsking] = useState<RowAction | null>(null);
  return (
    <>
      <Dropdown label={mt('rowActions', { name })} button={<MoreIcon />} buttonClassName="o-btn o-btn--secondary o-mp-row-menu" menuClassName="o-menu" align="end">
        {(close) => actions.map((action) => {
          const item = { role: 'menuitem', className: 'o-menu__item', 'data-destructive': action.destructive !== false || undefined } as const;
          if (action.to) return <Link key={action.label} to={action.to} {...item} onClick={close}>{action.label}</Link>;
          if (action.href) return <a key={action.label} href={action.href} target="_blank" rel="noopener noreferrer" {...item} onClick={close}>{action.label}</a>;
          return (
            <button key={action.label} type="button" {...item} disabled={action.disabled} onClick={() => {
              close();
              if (action.description) setAsking(action);
              else action.onSelect?.();
            }}>
              {action.label}
            </button>
          );
        })}
      </Dropdown>
      {asking && (
        <Dialog title={asking.label} onClose={() => setAsking(null)} buttons={[
          { label: label('views:dialog.cancel' as LabelKey), onClick: () => setAsking(null) },
          { label: asking.label, destructive: true, onClick: () => { setAsking(null); asking.onSelect?.(); } },
        ]}>
          <p>{asking.description}</p>
        </Dialog>
      )}
    </>
  );
}
