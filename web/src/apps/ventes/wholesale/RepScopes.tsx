// GW3 — M- screen Ventes › Configuration › Portée des vendeurs (pricelists.manage), the same look as Limites
// de remise: roles first, then people. Which customers a rep (sales.own) sees: "Ses clients" (the default
// when nothing is set) or "Tous les clients"; a person without a setting follows his role. The effective
// scope is the server's (a role holding sales.view sees every customer anyway). Your own row and your own
// role are read-only (the server refuses them: 403); the owner role -> owner_role_locked, said in French.
import { repScopesList, repScopesSet } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiFailure } from '../../../api/errors';
import { useApiClient, useOp } from '../../../api/query';
import { i18n } from '../../../i18n';
import { useSession } from '../../../auth/session';
import { useLabel } from '../../../shell/context';
import { LayersIcon, LockIcon, PersonIcon } from '../../../views/icons';
import { ErrorState, Loading } from '../../../views/states/states';
import type { LabelKey } from '../../registry';
import { roleLabel } from '../../parametres/logic';
import { InfoHint } from '../../../views/info/InfoHint';
import { wholesaleError } from './errors';
import { SectionTitle, WholesalePage } from './WholesalePage';

const k = (s: string) => `ventes:reps.scopes.${s}` as LabelKey;
type Scope = 'own' | 'all';

/** The select's value -> rep_scopes.set scope ('' = remove the setting). */
export const scopeValue = (v: string): Scope | null => (v === 'own' || v === 'all' ? v : null);

function ScopeCell({ id, current, inheritKey, readOnly, busy, onSave }: { id: string; current: Scope | null; inheritKey: LabelKey; readOnly: boolean; busy: boolean; onSave: (s: Scope | null) => Promise<boolean> }) {
  const label = useLabel();
  if (readOnly) return <span className="mo-ws-read"><LockIcon />{current === null ? label(inheritKey) : label(k(`scope.${current}`))}</span>;
  return (
    <select className="o-field__input" aria-label={id} value={current ?? ''} disabled={busy} onChange={(e) => void onSave(scopeValue(e.target.value))}>
      <option value="">{label(inheritKey)}</option>
      <option value="own">{label(k('scope.own'))}</option>
      <option value="all">{label(k('scope.all'))}</option>
    </select>
  );
}

export function RepScopesPage() {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const me = useSession().displayName ?? null;
  const q = useOp(repScopesList, {});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function set(input: { roleId: string | null; userId: string | null; scope: Scope | null }): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setError(null);
    try {
      await client.callOp(repScopesSet, input);
      await queryClient.invalidateQueries();
      return true;
    } catch (e) {
      // the owner role sees every customer: its own sentence (the wholesale one speaks of discount limits)
      setError(e instanceof ApiFailure && e.code === 'owner_role_locked' ? i18n.t('reps.errors.owner_role_locked', { ns: 'ventes' }) : wholesaleError(e));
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
        {error && <p className="mo-ws-alert" role="alert">{error}</p>}
        <section className="mo-ws-panel">
          <SectionTitle icon={<LayersIcon />} title={label(k('roles'))} count={roles.length} />
          <table data-mobile-rows="roles" className="mo-ws-table mo-ws-scopes" aria-label={label(k('roles'))}>
            <thead>
              <tr>
                <th>{label(k('columns.role'))}</th>
                <th>{label(k('columns.scope'))}</th>
                <th>{label(k('columns.effective'))}</th>
              </tr>
            </thead>
            <tbody>
              {roles.length === 0 && (
                <tr>
                  <td colSpan={3} className="mo-ws-note">
                    {label(k('emptyRoles'))}
                  </td>
                </tr>
              )}
              {roles.map((r) => (
                <tr key={r.roleId}>
                  <td data-rank="1">{roleLabel(r.roleName)}</td>
                  <td data-rank="2" data-caption={label(k('columns.scope'))}>
                    <ScopeCell id={`${label(k('columns.scope'))} ${roleLabel(r.roleName)}`} current={r.scope} inheritKey={k('notSet')} readOnly={mine?.roleId === r.roleId} busy={busy} onSave={(scope) => set({ roleId: r.roleId, userId: null, scope })} />
                  </td>
                  <td data-rank="3" data-caption={label(k('columns.effective'))}><span className="mo-ws-chip">{label(k(`scope.${r.effective}`))}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="mo-ws-panel">
          <SectionTitle icon={<PersonIcon />} title={label(k('people'))} count={people.length} />
          <table data-mobile-rows="roles" className="mo-ws-table mo-ws-scopes" aria-label={label(k('people'))}>
            <thead>
              <tr>
                <th>{label(k('columns.person'))}</th>
                <th>{label(k('columns.role'))}</th>
                <th>{label(k('columns.own'))}</th>
                <th>{label(k('columns.effective'))}</th>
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
                    {p.name}
                    {p === mine && <span className="mo-ws-note">{label('ventes:wholesale.limits.youSuffix')}</span>}
                  </td>
                  <td data-rank="2" data-caption={label(k('columns.role'))}>{roleName(p.roleId)}</td>
                  <td data-rank="3" data-caption={label(k('columns.own'))}>
                    <ScopeCell id={`${label(k('columns.own'))} ${p.name}`} current={p.scope} inheritKey={k('fromRole')} readOnly={p === mine} busy={busy} onSave={(scope) => set({ roleId: null, userId: p.userId, scope })} />
                  </td>
                  <td data-rank="4" data-caption={label(k('columns.effective'))}><span className="mo-ws-chip">{label(k(`scope.${p.effective}`))}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        {/* audit M11: the sentence that explains the page under it, the roles start higher */}
        <p className="mo-ws-note">
          {label(k('help'))}
          <InfoHint label={label(k('infoLabel'))}>{label(k('info'))}</InfoHint>
        </p>
      </>
    );
  };

  return <WholesalePage>{body()}</WholesalePage>;
}
