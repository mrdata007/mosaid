import { fiscalPurchaseSet, fiscalSaleSet, type OpInput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useApiClient } from '../../api/query';
import { useLabel } from '../../shell/context';
import { ApiFailure } from '../../api/errors';
import { Dialog } from '../../views/dialog/Dialog';
import { ErrorState } from '../../views/states/states';
import type { LabelKey } from '../registry';

export type Operation = OpInput<typeof fiscalSaleSet>['operation'];
export const OPERATIONS = ['GOODS', 'EQUIPMENT_WORKS', 'LISTED_SERVICE'] as const satisfies readonly Operation[];
type Props = { rec: { id: string; fiscalOperation?: Operation }; onClose: () => void };

function OperationDialog({ rec, onClose, sale }: Props & { sale: boolean }) {
  const client = useApiClient();
  const cache = useQueryClient();
  const label = useLabel();
  const [operation, select] = useState<Operation>(rec.fiscalOperation ?? 'GOODS');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  async function save() {
    if (busy) return;
    setBusy(true);
    try {
      await client.callOp(sale ? fiscalSaleSet : fiscalPurchaseSet, { id: rec.id, operation });
      await cache.invalidateQueries();
      onClose();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  const title = label(sale ? 'compta:money.fiscal.operation' : 'compta:money.fiscal.nature');
  return (
    <Dialog
      title={title}
      onClose={onClose}
      buttons={[
        { label: label('compta:money.fiscal.save'), primary: true, disabled: busy, onClick: save },
        { label: label('compta:money.cancel'), onClick: onClose },
      ]}
    >
      <label>
        {title}
        <select className="o-field__input" value={operation} onChange={(e) => select(e.target.value as Operation)}>
          {OPERATIONS.map((o) => (
            <option key={o} value={o}>
              {label(('compta:money.fiscal.' + o) as LabelKey)}
            </option>
          ))}
        </select>
      </label>
      {error ? <ErrorState error={error} message={error instanceof ApiFailure && error.code === 'document_linked' ? label('compta:money.fiscal.natureLocked')
        // the page offers this to purchases.manage only: a right refused here is the Checker's (a bill he approved); the owner has both
        : !sale && error instanceof ApiFailure && error.code === 'forbidden_role' ? label('compta:money.fiscal.natureApproved') : undefined} /> : null}
    </Dialog>
  );
}
export const SaleFiscalDialog = (props: Props) => <OperationDialog {...props} sale />;
export const PurchaseFiscalDialog = (props: Props) => <OperationDialog {...props} sale={false} />;
