import { useState } from 'react';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { Dropdown } from '../../views/Dropdown';
import { MoreIcon } from '../../views/icons';
import type { LabelKey } from '../registry';
import { mt } from './ui';

type RowAction = { label: string; description?: string; onSelect: () => void };

/** Secondary changes to an individual row. Domain dialogs can supply their own confirmation. */
export function RowActions({ name, actions }: { name: string; actions: RowAction[] }) {
  const label = useLabel();
  const [asking, setAsking] = useState<RowAction | null>(null);
  return (
    <>
      <Dropdown label={mt('rowActions', { name })} button={<MoreIcon />} buttonClassName="o-btn o-btn--secondary o-mp-row-menu" menuClassName="o-menu" align="end">
        {(close) => actions.map((action) => (
          <button key={action.label} type="button" role="menuitem" className="o-menu__item" data-destructive onClick={() => {
            close();
            if (action.description) setAsking(action);
            else action.onSelect();
          }}>
            {action.label}
          </button>
        ))}
      </Dropdown>
      {asking && (
        <Dialog title={asking.label} onClose={() => setAsking(null)} buttons={[
          { label: label('views:dialog.cancel' as LabelKey), onClick: () => setAsking(null) },
          { label: asking.label, primary: true, destructive: true, onClick: () => { setAsking(null); asking.onSelect(); } },
        ]}>
          <p>{asking.description}</p>
        </Dialog>
      )}
    </>
  );
}
