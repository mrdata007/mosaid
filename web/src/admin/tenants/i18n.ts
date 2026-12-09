// The `admin-tenants` catalogue joins the admin i18n instance when this folder is first imported (until i18n.ts lists it
// among the admin resources). Safe to import many times.
import tenants from '../../i18n/fr/admin-tenants.json';
import { adminI18n } from '../i18n';

export const TENANTS_NS = 'admin-tenants';
if (!adminI18n.hasResourceBundle('fr', TENANTS_NS)) adminI18n.addResourceBundle('fr', TENANTS_NS, tenants, true, true);
