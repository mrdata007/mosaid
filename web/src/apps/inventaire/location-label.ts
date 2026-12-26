// Display-only: the places the system creates in French read in the interface language (issue #352). The stored name
// is never changed. The database seeds the default warehouse « Entrepôt principal » and the damaged place « Rebut »
// (db/migrations/0561_default_locations_and_receipt_perms.sql), and names a site's store « Chantier <year-number> ... »
// (0079). The default warehouse is translated only with that exact name AND, where the row says so, when it is the
// default (isDefault !== false); rows that carry no isDefault (stock moves, lots) match on the exact string alone.
// A name the company typed or edited is shown as it is.
import { i18n } from '../../i18n';

export const SEEDED_DEFAULT_WAREHOUSE_NAME = 'Entrepôt principal';

export function locationLabel(name: string, isDefault?: boolean): string;
export function locationLabel(name: string | null | undefined, isDefault?: boolean): string | null;
export function locationLabel(name: string | null | undefined, isDefault?: boolean): string | null {
  if (name == null) return null;
  if (name === SEEDED_DEFAULT_WAREHOUSE_NAME && isDefault !== false) return i18n.t('defaultWarehouse', { ns: 'common' });
  if (i18n.language !== 'ar') return name;
  if (name === 'Rebut') return 'التالف';
  // The site number is isolated: after an Arabic word, « 2026-0001 » would otherwise read « 0001-2026 ».
  return name.replace(/^Chantier (\d{4}-\d+)/, 'ورش \u2066$1\u2069');
}
