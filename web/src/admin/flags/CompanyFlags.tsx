// Company page: the five module switches of one company (toggle grid). Everything is ON by default.
// Read by every role (lecture sees the state, no switch moves); exploitation switches; turning a module OFF asks
// the staff PIN (the server asks, the page reacts). The change is optimistic and rolls back with a toast on failure.
import { useCallback } from 'react';
import { ErrorState, Loading } from '../../views/states/states';
import { useAdminSession } from '../session';
import { useT } from '../security/t';
import '../security/security.css';
import { MODULE_KEYS, useModuleChange, type ModuleKey, type Modules } from './useModuleChange';
import { useStaffGet } from './useStaffGet';

/** One switch (role="switch") with its text: the state is never colour alone. */
export function ModuleSwitch({ label, on, disabled, busy, onToggle }: { label: string; on: boolean; disabled?: boolean; busy?: boolean; onToggle: () => void }) {
  return <button type="button" role="switch" className="mo-flags__switch" aria-checked={on} aria-label={label} aria-busy={busy || undefined} disabled={disabled || busy} onClick={onToggle} />;
}

export function CompanyFlags({ companyId, companyName }: { companyId: string; companyName?: string }) {
  const t = useT();
  const { canWrite } = useAdminSession();
  const q = useStaffGet<{ modules: Modules }>(`/companies/${encodeURIComponent(companyId)}/modules`);
  const change = useModuleChange();
  const { update } = q;
  const set = useCallback((m: ModuleKey) => (enabled: boolean) => update((d) => ({ ...d, modules: { ...d.modules, [m]: enabled } })), [update]);

  if (q.error && !q.data) return <ErrorState error={q.error} message={t('flags.loadError')} onRetry={q.reload} />;
  if (!q.data) return <Loading rows={5} />;
  const modules = q.data.modules;

  return (
    <section className="mo-adm-section" aria-labelledby="mo-flags-title" data-testid="company-flags">
      <h2 id="mo-flags-title" className="mo-adm-h2">
        {t('flags.title')}
      </h2>
      <p className="mo-adm-reason__help">{canWrite ? t('flags.help') : `${t('flags.help')} ${t('flags.readOnly')}`}</p>
      <div className="mo-flags">
        {MODULE_KEYS.map((m) => {
          const on = modules[m];
          const label = t(`flags.modules.${m}.name`);
          return (
            <div key={m} className="mo-flags__row" data-module={m}>
              <div>
                <p className="mo-flags__name">{label}</p>
                <p className="mo-flags__help">{t(`flags.modules.${m}.help`)}</p>
              </div>
              <span className="o-badge" data-tone={on ? 'success' : 'neutral'}>
                {on ? t('flags.on') : t('flags.off')}
              </span>
              <ModuleSwitch
                label={label}
                on={on}
                disabled={!canWrite}
                busy={change.isPending(companyId, m)}
                onToggle={() => change.request({ id: companyId, name: companyName }, m, !on, set(m))}
              />
            </div>
          );
        })}
      </div>
      {change.dialog}
    </section>
  );
}
