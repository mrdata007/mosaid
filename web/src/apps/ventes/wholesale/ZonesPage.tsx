// GW3 — M- screen Ventes › Configuration › Zones de livraison (partners.edit): the company's delivery zones by
// position (delivery_zones.list | save). A zone is renamed, moved or archived in place; a new one gets the
// next position. Customers take a zone on their form (tab Ventes & Achats).
import { deliveryZonesList, deliveryZonesSave } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useApiClient, useOp } from '../../../api/query';
import { Breadcrumbs, useAction } from '../../../shell/ActionPage';
import { useLabel } from '../../../shell/context';
import { ControlPanel } from '../../../views/ControlPanel';
import { ErrorState, Loading } from '../../../views/states/states';
import type { LabelKey } from '../../registry';
import { wholesaleError } from './errors';
import './wholesale.css';

const k = (s: string) => `ventes:reps.zones.${s}` as LabelKey;

/** The position a new zone takes: after the last one. */
export const nextPosition = (zones: readonly { position: number }[]): number => zones.reduce((m, z) => Math.max(m, z.position), 0) + 1;

function NameCell({ id, name, busy, onSave }: { id: string; name: string; busy: boolean; onSave: (name: string) => Promise<boolean> }) {
  const label = useLabel();
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? name;
  return (
    <span className="o-wholesale-actions" style={{ marginTop: 0 }}>
      <input className="o-field__input" aria-label={id} maxLength={60} value={shown} onChange={(e) => setText(e.target.value)} />
      {text !== null && text.trim() !== name && (
        <button type="button" className="o-btn o-btn--secondary" disabled={busy || text.trim() === ''} onClick={() => void onSave(text.trim()).then((ok) => ok && setText(null))}>
          {label(k('save'))}
        </button>
      )}
    </span>
  );
}

export function ZonesPage() {
  const a = useAction();
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const q = useOp(deliveryZonesList, {});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');

  async function save(input: { id?: string; name?: string; position?: number; active?: boolean }): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setError(null);
    try {
      await client.callOp(deliveryZonesSave, input);
      await queryClient.invalidateQueries();
      return true;
    } catch (e) {
      setError(wholesaleError(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const body = () => {
    if (q.isPending) return <Loading rows={3} />;
    if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
    const zones = q.data;
    return (
      <div className="o-wholesale-page">
        <p className="o-wholesale-muted">{label(k('help'))}</p>
        <table className="o-wholesale-table" aria-label={label(k('title'))}>
          <thead>
            <tr>
              <th data-num>{label(k('columns.position'))}</th>
              <th>{label(k('columns.name'))}</th>
              <th>{label(k('columns.active'))}</th>
            </tr>
          </thead>
          <tbody>
            {zones.length === 0 && (
              <tr>
                <td colSpan={3} className="o-wholesale-muted">
                  {label(k('empty'))}
                </td>
              </tr>
            )}
            {zones.map((z) => (
              <tr key={z.id}>
                <td data-num>{z.position}</td>
                <td>
                  <NameCell id={`${label(k('columns.name'))} ${z.position}`} name={z.name} busy={busy} onSave={(n) => save({ id: z.id, name: n })} />
                </td>
                <td>
                  <label className="o-zone-toggle">
                    <input type="checkbox" aria-label={`${label(k('columns.active'))} ${z.name}`} checked={z.active} disabled={busy} onChange={(e) => void save({ id: z.id, active: e.target.checked })} />
                    {label(k('columns.active'))}
                  </label>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="o-wholesale-actions">
          <input className="o-field__input" aria-label={label(k('newName'))} placeholder={label(k('newName'))} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
          <button type="button" className="o-btn o-btn--secondary" disabled={busy || name.trim() === ''} onClick={() => void save({ name: name.trim(), position: nextPosition(zones) }).then((ok) => ok && setName(''))}>
            {label(k('add'))}
          </button>
        </div>
        {error && (
          <p className="o-field__error" role="alert">
            {error}
          </p>
        )}
      </div>
    );
  };

  return (
    <div className="o-view">
      <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} />
      <div className="o-content">{body()}</div>
    </div>
  );
}
