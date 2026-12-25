import { itemsSave, suppliersCreate, unitsList, unitsSave } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useApiClient, useOp } from '../api/query';
import { Dialog } from '../views/dialog/Dialog';
import type { Many2OneSource, Option } from '../views/form/types';
import { ErrorState } from '../views/states/states';
import { unitLabel } from '../i18n/seed-label';

type Kind = 'supplier' | 'item' | 'unit';

function useCreateRecord(kind: Kind, onCreated: (option: Option) => void) {
  const { t } = useTranslation('views');
  const client = useApiClient();
  const cache = useQueryClient();
  const [name, setName] = useState<string | null>(null);
  const [unit, setUnit] = useState('');
  const [unitCode, setUnitCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const units = useOp(unitsList, {}, { enabled: kind === 'item' && name !== null });
  const firstUnit = kind === 'item' && units.data?.length === 0;
  const unitId = unit || (units.data?.length === 1 ? units.data[0]!.id : '');
  const ready = name?.trim() && (kind !== 'item' || (firstUnit ? unitCode.trim() : unitId));
  async function save() {
    if (name === null || !ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      let result: { id: string };
      let baseUnitId: string | undefined;
      if (kind === 'item') {
        baseUnitId = unitId;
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
      const keys = kind === 'item' ? ['items.list', 'items.pick', 'stock.items'] : kind === 'supplier' ? ['suppliers.list'] : [unitsList.name];
      await Promise.all(keys.map((key) => cache.invalidateQueries({ queryKey: [key] })));
      onCreated({ value: result.id, label: name.trim(), ...(baseUnitId ? { baseUnitId } : {}) });
      setName(null);
    } catch (failure) {
      setError(failure);
      if (firstUnit) void units.refetch();
    } finally {
      setBusy(false);
    }
  }
  function openCreate(initial: string) {
    setName(initial);
    setUnit('');
    setUnitCode('');
    setError(null);
  }
  const dialog = name !== null && createPortal(
    <Dialog
      title={t(`creation.${kind}`)}
      centered
      compact
      busy={busy}
      onClose={() => setName(null)}
      buttons={[
        { label: t('form.save'), primary: true, disabled: !ready, onClick: () => void save() },
        { label: t('dialog.cancel'), onClick: () => setName(null) },
      ]}
    >
      <label className="o-dialog__field" data-quick-create={kind}>
        {t(kind === 'unit' ? 'creation.unitCode' : 'creation.name')}
        <input className="o-field__input" value={name} required disabled={busy} maxLength={kind === 'unit' ? 40 : 120} onChange={(e) => setName(e.target.value)} />
      </label>
      {kind === 'item' && (firstUnit ? (
        <label className="o-dialog__field">
          {t('creation.unitCode')}
          <input className="o-field__input" value={unitCode} required disabled={busy} maxLength={40} onChange={(e) => setUnitCode(e.target.value)} />
        </label>
      ) : (
        <label className="o-dialog__field">
          {t('creation.selectUnit')}
          <select className="o-field__input" value={unitId} required disabled={busy || !units.data} onChange={(e) => setUnit(e.target.value)}>
            {units.data?.length !== 1 && <option value="">{t('creation.selectUnit')}</option>}
            {units.data?.map((u) => <option key={u.id} value={u.id}>{unitLabel(u.code)}</option>)}
          </select>
        </label>
      ))}
      {kind === 'item' && units.isError && <ErrorState error={units.error} onRetry={() => void units.refetch()} />}
      {error != null && <ErrorState error={error} />}
    </Dialog>, document.body);
  return { openCreate, dialog };
}

const creation: Record<Kind, NonNullable<Many2OneSource['create']>> = {
  supplier: { permission: 'partners.edit', label: 'views:creation.supplier', help: 'views:creation.askSupplier' },
  item: { permission: 'catalog.edit', label: 'views:creation.item', help: 'views:creation.askItem' },
  unit: { permission: 'catalog.edit', label: 'views:creation.unit', help: 'views:creation.askUnit' },
};

export function purchasePicker(kind: Kind, source: Many2OneSource): Many2OneSource {
  return {
    create: creation[kind],
    useOptions(text, onCreated, open) {
      const choices = source.useOptions(text, onCreated, open);
      return { ...choices, ...useCreateRecord(kind, onCreated) };
    },
  };
}
