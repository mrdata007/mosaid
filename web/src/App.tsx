// Placeholder root until the shell (W6). It reads the contract so the build proves the
// `file:` link to @erp/contract resolves (TypeScript `.js` suffixes -> `.ts`, one Zod instance).
import { ALL_OPS, mePermissions } from '@erp/contract';
import { useTranslation } from 'react-i18next';
import { useOp } from './api/query';
import { useSession } from './auth/session';

export function App() {
  const { t } = useTranslation();
  const s = useSession();
  const perms = useOp(mePermissions, {});
  return (
    <main id="app" data-ops={ALL_OPS.length} data-permissions={perms.data?.length ?? ''}>
      <h1 className="mo-wordmark">{t('app.name')}</h1>
      <button type="button" onClick={() => void s.logout()}>
        {t('logout', { ns: 'auth' })}
      </button>
    </main>
  );
}
