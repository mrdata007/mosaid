import { itemsSave, suppliersCreate, unitsList, unitsSave } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useApiClient, useOp } from '../api/query';
import { Dialog } from '../views/dialog/Dialog';
import type { Many2OneCreateProps, Many2OneSource } from '../views/form/types';
import { ErrorState } from '../views/states/states';

type Kind = 'supplier' | 'item' | 'unit';

function CreateRecord({ kind, initialName, onCreated, onClose }: Many2OneCreateProps & { kind: Kind }) {
  const { t } = useTranslation('views');
  const client = useApiClient();
  const cache = useQueryClient();
  const [name, setName] = useState(initialName);
  const [unit, setUnit] = useState('');
  const [unitCode, setUnitCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const units = useOp(unitsList, {}, { enabled: kind === 'item' });
  const firstUnit = kind === 'item' && units.data?.length === 0;
  const unitId = unit || (units.data?.length === 1 ? units.data[0]!.id : '');
  const ready = name.trim() && (kind !== 'item' || (firstUnit ? unitCode.trim() : unitId));
  async function save() {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      let result: { id: string };
      if (kind === 'item') {
        let baseUnitId = unitId;
        if (firstUnit) {
          baseUnitId = (await client.callOp(unitsSave, { code: unitCode.trim() })).id;
          setUnit(baseUnitId);
          await cache.invalidateQueries({ queryKey: [unitsList.name] });
        }
        result = await client.callOp(itemsSave, { name: name.trim(), baseUnitId });
      } else if (kind === 'supplier') {
        result = await client.callOp(suppliersCreate, { name: name.trim(), legal: {} });
      } else {
        result = await client.callOp(unitsSave, { code: name.trim() });
      }
      const keys = kind === 'item' ? ['items.list', 'stock.items'] : kind === 'supplier' ? ['suppliers.list'] : [unitsList.name];
      await Promise.all(keys.map((key) => cache.invalidateQueries({ queryKey: [key] })));
      onCreated({ value: result.id, label: name.trim() });
    } catch (failure) {
      setError(failure);
      if (firstUnit) void units.refetch();
    } finally {
      setBusy(false);
    }
  }
  return createPortal(
    <Dialog title={t(`creation.${kind}`)} onClose={() => { if (!busy) onClose(); }}
      buttons={[{ label: t('form.save'), primary: true, disabled: busy || !ready, onClick: () => void save() }]}>
      <label>{t(kind === 'unit' ? 'creation.unitCode' : 'creation.name')}
        <input className="o-field__input" value={name} maxLength={kind === 'unit' ? 40 : 120} onChange={(e) => setName(e.target.value)} />
      </label>
      {kind === 'item' && (firstUnit ? (
        <label>{t('creation.unitCode')}<input className="o-field__input" value={unitCode} maxLength={40} onChange={(e) => setUnitCode(e.target.value)} /></label>
      ) : (
        <label>{t('creation.selectUnit')}<select value={unitId} onChange={(e) => setUnit(e.target.value)}>
          <option value="">{t('creation.selectUnit')}</option>
          {units.data?.map((u) => <option key={u.id} value={u.id}>{u.code}</option>)}
        </select></label>
      ))}
      {kind === 'item' && units.isError && <ErrorState error={units.error} onRetry={() => void units.refetch()} />}
      {error != null && <ErrorState error={error} />}
    </Dialog>, document.body);
}

type Create = NonNullable<Many2OneSource['create']>;
export const newSupplier: Create = { permission: 'partners.edit', label: 'views:creation.supplier', help: 'views:creation.askSupplier', dialog: (props) => <CreateRecord {...props} kind="supplier" /> };
export const newItem: Create = { permission: 'catalog.edit', label: 'views:creation.item', help: 'views:creation.askItem', dialog: (props) => <CreateRecord {...props} kind="item" /> };
export const newUnit: Create = { permission: 'catalog.edit', label: 'views:creation.unit', help: 'views:creation.askUnit', dialog: (props) => <CreateRecord {...props} kind="unit" /> };
