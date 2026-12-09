// The `admin-flags` catalogue (web/src/i18n/fr/admin-flags.json) joins the admin dashboard's own i18next instance
// the moment one of these screens is imported, so no shared file has to list it. Keys are checked by the tests.
import { useTranslation } from 'react-i18next';
import adminFlags from '../../i18n/fr/admin-flags.json';
import { adminI18n } from '../i18n';

adminI18n.addResourceBundle('fr', 'admin-flags', adminFlags, true, true);

export type FlagsT = (key: string, options?: Record<string, unknown>) => string;

/** The translator of the staff PIN / module screens (French only, like the rest of the admin dashboard). */
export function useT(): FlagsT {
  // typed as the 'admin' catalogue only to satisfy the app-wide key typing; the namespace at run time is admin-flags
  const { t } = useTranslation('admin-flags' as 'admin');
  return t as unknown as FlagsT;
}
