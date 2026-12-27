// GW2 — M- screen Ventes › Configuration › Limites de remise (pricelists.manage). Roles first, then people:
// the extra % a person may go under the proposed price (discount_limits.*). A role without a setting = 0 %;
// a person without one = the role's (the effective % is the server's). The owner role is never listed (no
// limit); your own row and your own role are read-only (the server refuses them too: 403); an owner row
// is refused by the server (owner_role_locked), said in French.
import { i18n } from '../../../i18n';
import { discountLimitsList, discountLimitsSet } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useApiClient, useOp } from '../../../api/query';
import { useSession } from '../../../auth/session';
import { useLabel } from '../../../shell/context';
import { CheckIcon, LayersIcon, LockIcon, PersonIcon } from '../../../views/icons';
import { ErrorState, Loading } from '../../../views/states/states';
import type { LabelKey } from '../../registry';
import { roleLabel } from '../../parametres/logic';
import { wholesaleError } from './errors';
import { parsePercentBp, percentInput, percentText } from './pricing';
import { SectionTitle, WholesalePage } from './WholesalePage';
import './discount-limits.css';

const k = (s: string) => `ventes:wholesale.limits.${s}` as LabelKey;

/** The value sent for what was typed: '' = remove the setting (null); else bp; 'invalid' when not a %. */
export function limitValue(text: string): number | null | 'invalid' {
  return parsePercentBp(text);
}

function LimitCell({ id, current, readOnly, personal, busy, onSave }: { id: string; current: number | null; readOnly: boolean; personal?: boolean; busy: boolean; onSave: (bp: number | null) => Promise<boolean> }) {
  const label = useLabel();
  const [edit, setEdit] = useState<{ text: string | null; saved: boolean }>({ text: null, saved: false });
  const { text, saved } = edit;
  const feedback = useId();
  const shown = text ?? (current === null ? '' : percentInput(current) || '0');
  const v = limitValue(shown);
  const invalid = v === 'invalid';
  const fallback = personal ? label(k('inherited')) : '0';
  if (readOnly) return (
    <span className="mo-ws-read">
      <LockIcon />
      <span className="mo-limit-access">{label(k('readOnly'))}</span>
      {current === null && personal ? fallback : <bdi dir="ltr">{i18n.t('wholesale.pct', { ns: 'ventes', pct: current === null ? fallback : percentText(current) })}</bdi>}
    </span>
  );
  return (
    <form className="mo-limit-edit" onSubmit={(event) => {
      event.preventDefault();
      if (text === null || v === 'invalid' || busy) return;
      void onSave(v).then((ok) => {
        // Only the submitted edit can be cleared or marked as saved.
        if (ok) setEdit((latest) => latest === edit ? { text: null, saved: true } : latest);
      });
    }}>
      <span className="mo-limit-field">
        <input className="o-field__input" aria-label={id} inputMode="decimal" dir={shown || !personal ? 'ltr' : 'auto'}
          value={shown} placeholder={fallback} aria-invalid={invalid || undefined} aria-describedby={invalid ? feedback : undefined}
          onChange={(event) => setEdit({ text: event.target.value, saved: false })} />
        {(!personal || shown) && <span aria-hidden="true">{label('ventes:wholesale.percentSign')}</span>}
      </span>
      {text !== null && (
        <button type="submit" className="o-btn o-btn--primary" disabled={busy || invalid}>{label(k('save'))}</button>
      )}
      {saved && <span className="mo-limit-saved" role="status"><CheckIcon />{label('ventes:credit.settings.saved')}</span>}
      {invalid && <span className="o-field__error" id={feedback} role="alert">{label(k('invalid'))}</span>}
    </form>
  );
}

export function DiscountLimitsPage() {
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
      <>
        {error && <p className="mo-ws-alert mo-limit-error" role="alert">{error}</p>}
        <section className="mo-ws-panel mo-limit-panel">
          <header>
            <SectionTitle icon={<LayersIcon />} title={label(k('roles'))} count={roles.length} />
            <p className="mo-ws-note">{label(k('roleHint'))}</p>
          </header>
          <table className="mo-ws-table mo-limit-roles" aria-label={label(k('roles'))}>
            <thead>
              <tr>
                <th scope="col">{label(k('columns.role'))}</th>
                <th scope="col">{label(k('columns.max'))}</th>
              </tr>
            </thead>
            <tbody>
              {roles.length === 0 && (
                <tr>
                  <td colSpan={2} className="mo-ws-note">
                    {label(k('emptyRoles'))}
                  </td>
                </tr>
              )}
              {roles.map((r) => (
                <tr key={r.roleId}>
                  <td data-rank="1">{roleLabel(r.roleName)}</td>
                  <td>
                    <LimitCell id={`${label(k('columns.max'))} ${roleLabel(r.roleName)}`} current={r.maxDiscountBp} readOnly={mine?.roleId === r.roleId} busy={busy} onSave={(bp) => set({ roleId: r.roleId, userId: null, maxDiscountBp: bp })} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="mo-ws-panel mo-limit-panel">
          <header>
            <SectionTitle icon={<PersonIcon />} title={label(k('people'))} count={people.length} />
            <p className="mo-ws-note">{label(k('peopleHint'))}</p>
          </header>
          <table data-mobile-rows="roles" className="mo-ws-table mo-limit-people" aria-label={label(k('people'))}>
            <thead>
              <tr>
                <th scope="col">{label(k('columns.person'))}</th>
                <th scope="col">{label(k('columns.role'))}</th>
                <th scope="col">{label(k('columns.own'))}</th>
                <th scope="col" data-num>{label(k('columns.effective'))}</th>
              </tr>
            </thead>
            <tbody>
              {people.length === 0 && (
                <tr>
                  <td colSpan={4} className="mo-ws-note">
                    {label(k('emptyPeople'))}
                  </td>
                </tr>
              )}
              {people.map((p) => (
                <tr key={p.userId}>
                  <td data-rank="1" data-caption={label(k('columns.person'))}>
                    <span><bdi>{p.name}</bdi>{p === mine && <span className="mo-ws-note">{label(k('youSuffix'))}</span>}</span>
                  </td>
                  <td data-rank="2" data-caption={label(k('columns.role'))}>{roleName(p.roleId)}</td>
                  <td data-rank="3" data-caption={label(k('columns.own'))}>
                    <LimitCell id={`${label(k('columns.own'))} ${p.name}`} current={p.maxDiscountBp} personal readOnly={p === mine} busy={busy} onSave={(bp) => set({ roleId: null, userId: p.userId, maxDiscountBp: bp })} />
                  </td>
                  <td data-rank="4" data-caption={label(k('columns.effective'))} data-num><bdi dir="ltr" className="mo-limit-effective">{i18n.t('wholesale.pct', { ns: 'ventes', pct: percentText(p.effectiveBp) })}</bdi></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        {/* audit M11: the sentence that explains the page under it, the roles start higher */}
        <p className="mo-ws-note o-wholesale-muted">{label(k('help'))}</p>
      </>
    );
  };

  return <WholesalePage>{body()}</WholesalePage>;
}
