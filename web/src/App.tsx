// Placeholder root until the shell (W6). It reads the contract so the build proves the
// `file:` link to @erp/contract resolves (TypeScript `.js` suffixes -> `.ts`, one Zod instance).
import { ALL_OPS } from '@erp/contract';
import { useTranslation } from 'react-i18next';
import { STATUSES, Shape } from './mosaid/Shape';

export function App() {
  const { t } = useTranslation();
  return (
    <main id="app" data-ops={ALL_OPS.length}>
      <h1 className="mo-wordmark">{t('app.name')}</h1>
      <ul>
        {STATUSES.map((s) => (
          <li key={s}>
            <Shape s={s} /> {t(`status.${s}`)}
          </li>
        ))}
      </ul>
    </main>
  );
}
