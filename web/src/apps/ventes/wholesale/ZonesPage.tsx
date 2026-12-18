// GW3 — M- screen Ventes › Configuration › Zones de livraison (partners.edit): the company's delivery zones by
// position (delivery_zones.list | save). A zone is renamed, moved or archived in place; a new one gets the
// next position. Customers take a zone on their form (tab Ventes & Achats).
import { deliveryZonesList, deliveryZonesSave } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useApiClient, useOp } from '../../../api/query';
import { useLabel } from '../../../shell/context';
import { PlusIcon, TruckIcon } from '../../../views/icons';
import { ErrorState, Loading } from '../../../views/states/states';
import type { LabelKey } from '../../registry';
import { InfoHint } from '../../../views/info/InfoHint';
import { wholesaleError } from './errors';
import { WholesalePage } from './WholesalePage';

const k = (s: string) => `ventes:reps.zones.${s}` as LabelKey;

/** The position a new zone takes: after the last one. */
export const nextPosition = (zones: readonly { position: number }[]): number => zones.reduce((m, z) => Math.max(m, z.position), 0) + 1;

function NameCell({ id, name, busy, onSave }: { id: string; name: string; busy: boolean; onSave: (name: string) => Promise<boolean> }) {
  const label = useLabel();
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? name;
  return (
    <span className="mo-ws-rename">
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
      <section className="mo-ws-panel">
        <form className="mo-ws-create" onSubmit={(e) => {
          e.preventDefault();
          if (!busy && name.trim()) void save({ name: name.trim(), position: nextPosition(zones) }).then((ok) => ok && setName(''));
        }}>
          <div className="mo-ws-create__head">
            <label htmlFor="new-zone"><TruckIcon />{label(k('newName'))}</label>
            <InfoHint label={label(k('infoLabel'))}>{label(k('help'))}</InfoHint>
          </div>
          <input id="new-zone" className="o-field__input" required placeholder={label(k('placeholder'))} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
          <button type="submit" className="o-btn o-btn--primary" disabled={busy || !name.trim()}>
            <PlusIcon />{label(k('add'))}
          </button>
        </form>
        {error && <p className="mo-ws-alert" role="alert">{error}</p>}
        <table className="mo-ws-table mo-ws-zones" aria-label={label(k('title'))}>
          <thead>
            <tr>
              <th>{label(k('columns.position'))}</th>
              <th>{label(k('columns.name'))}</th>
              <th>{label(k('columns.active'))}</th>
            </tr>
          </thead>
          <tbody>
            {zones.length === 0 && (
              <tr>
                <td colSpan={3} className="mo-ws-note">
                  {label(k('empty'))}
                </td>
              </tr>
            )}
            {zones.map((z) => (
              <tr key={z.id}>
                <td><span className="mo-ws-order">{z.position}</span></td>
                <td>
                  <NameCell id={`${label(k('columns.name'))} ${z.position}`} name={z.name} busy={busy} onSave={(n) => save({ id: z.id, name: n })} />
                </td>
                <td>
                  <label className="mo-ws-toggle">
                    <input type="checkbox" aria-label={`${label(k('columns.active'))} ${z.name}`} checked={z.active} disabled={busy} onChange={(e) => void save({ id: z.id, active: e.target.checked })} />
                    <span>{label(k(z.active ? 'columns.active' : 'inactive'))}</span>
                  </label>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    );
  };

  return <WholesalePage>{body()}</WholesalePage>;
}
