// GW2 — M- screen Ventes › Configuration › Limites de remise (pricelists.manage). Roles first, then people:
// the extra % a person may go under the proposed price (discount_limits.*). A role without a setting = 0 %;
// a person without one = the role's (the effective % is the server's). The owner role is never listed (no
// limit); your own row and your own role are read-only (the server refuses them too: 403); an owner row
// is refused by the server (owner_role_locked), said in French.
import { i18n } from '../../../i18n';
import { discountLimitsList, discountLimitsSet } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useApiClient, useOp } from '../../../api/query';
import { useSession } from '../../../auth/session';
import { Breadcrumbs, useAction } from '../../../shell/ActionPage';
import { useLabel } from '../../../shell/context';
import { ControlPanel } from '../../../views/ControlPanel';
import { ErrorState, Loading } from '../../../views/states/states';
import type { LabelKey } from '../../registry';
import { roleLabel } from '../../parametres/logic';
import { wholesaleError } from './errors';
import { parsePercentBp, percentInput, percentText } from './pricing';
import './wholesale.css';

const k = (s: string) => `ventes:wholesale.limits.${s}` as LabelKey;

/** The value sent for what was typed: '' = remove the setting (null); else bp; 'invalid' when not a %. */
export function limitValue(text: string): number | null | 'invalid' {
  return parsePercentBp(text);
}

function LimitCell({ id, current, readOnly, busy, onSave }: { id: string; current: number | null; readOnly: boolean; busy: boolean; onSave: (bp: number | null) => Promise<boolean> }) {
  const label = useLabel();
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? (current === null ? '' : percentInput(current) || '0');
  const v = limitValue(shown);
  if (readOnly) return <span>{current === null ? null : i18n.t('wholesale.pct', { ns: 'ventes', pct: percentText(current) })}</span>;
  return (
    <span className="o-wholesale-actions" style={{ marginTop: 0 }}>
      <input className="o-field__input o-wholesale-limit-input" inputMode="decimal" aria-label={id} value={shown} aria-invalid={v === 'invalid' || undefined} onChange={(e) => setText(e.target.value)} />
      <span>{label('ventes:wholesale.percentSign')}</span>
      {text !== null && (
        <button type="button" className="o-btn o-btn--secondary" disabled={busy || v === 'invalid'} onClick={() => v !== 'invalid' && void onSave(v).then((ok) => ok && setText(null))}>
          {label(k('save'))}
        </button>
      )}
    </span>
  );
}

export function DiscountLimitsPage() {
  const a = useAction();
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const me = useSession().displayName ?? null;
  const q = useOp(discountLimitsList, {});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function set(input: { roleId: string | null; userId: string | null; maxDiscountBp: number | null }): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setError(null);
    try {
      await client.callOp(discountLimitsSet, input);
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
    if (q.isPending) return <Loading rows={4} />;
    if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
    const { roles, people } = q.data;
    // own row: the signed-in name (the list has no "me" flag); the server refuses it anyway (403)
    const mine = people.find((p) => me !== null && p.name === me);
    const roleName = (id: string) => roleLabel(roles.find((r) => r.roleId === id)?.roleName ?? '');
    return (
      <div className="o-wholesale-page">
        <p className="o-wholesale-muted">{label(k('help'))}</p>
        <div className="o-wholesale-section">{label(k('roles'))}</div>
        <table className="o-wholesale-table" aria-label={label(k('roles'))}>
          <thead>
            <tr>
              <th>{label(k('columns.role'))}</th>
              <th>{label(k('columns.max'))}</th>
            </tr>
          </thead>
          <tbody>
            {roles.length === 0 && (
              <tr>
                <td colSpan={2} className="o-wholesale-muted">
                  {label(k('emptyRoles'))}
                </td>
              </tr>
            )}
            {roles.map((r) => (
              <tr key={r.roleId}>
                <td>{roleLabel(r.roleName)}</td>
                <td>
                  <small>{label('ventes:emptyRole')}</small>
                  <LimitCell id={`${label(k('columns.max'))} ${roleLabel(r.roleName)}`} current={r.maxDiscountBp} readOnly={mine?.roleId === r.roleId} busy={busy} onSave={(bp) => set({ roleId: r.roleId, userId: null, maxDiscountBp: bp })} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="o-wholesale-section">{label(k('people'))}</div>
        <table data-mobile-rows="roles" className="o-wholesale-table" aria-label={label(k('people'))}>
          <thead>
            <tr>
              <th>{label(k('columns.person'))}</th>
              <th>{label(k('columns.role'))}</th>
              <th>{label(k('columns.own'))}</th>
              <th data-num>{label(k('columns.effective'))}</th>
            </tr>
          </thead>
          <tbody>
            {people.length === 0 && (
              <tr>
                <td colSpan={4} className="o-wholesale-muted">
                  {label(k('emptyPeople'))}
                </td>
              </tr>
            )}
            {people.map((p) => (
              <tr key={p.userId}>
                <td data-rank="1" data-caption={label(k('columns.person'))}>
                  {p.name}
                  {p === mine && <span className="o-wholesale-muted">{label(k('youSuffix'))}</span>}
                </td>
                <td data-rank="2" data-caption={label(k('columns.role'))}>{roleName(p.roleId)}</td>
                <td data-rank="3" data-caption={label(k('columns.own'))}>
                  <small>{label('ventes:emptyPerson')}</small>
                  <LimitCell id={`${label(k('columns.own'))} ${p.name}`} current={p.maxDiscountBp} readOnly={p === mine} busy={busy} onSave={(bp) => set({ roleId: null, userId: p.userId, maxDiscountBp: bp })} />
                </td>
                <td data-rank="4" data-caption={label(k('columns.effective'))} data-num>{i18n.t('wholesale.pct', { ns: 'ventes', pct: percentText(p.effectiveBp) })}</td>
              </tr>
            ))}
          </tbody>
        </table>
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
