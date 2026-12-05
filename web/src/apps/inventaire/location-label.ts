// Display-only: the system-created default warehouse reads in the interface language (issue #352).
// The stored name is never changed. The database seeds the default warehouse as « Entrepôt principal »
// (db/migrations/0561_default_locations_and_receipt_perms.sql). A place is shown under the translated label only when
// it carries that exact seeded name AND, where the row says so, is the default (isDefault !== false). A name the
// company typed or edited is shown as it is. Rows that carry no isDefault (stock moves, lots) are matched on the exact
// seeded string alone.
import { i18n } from '../../i18n';

export const SEEDED_DEFAULT_WAREHOUSE_NAME = 'Entrepôt principal';

export function locationLabel(name: string, isDefault?: boolean): string;
export function locationLabel(name: string | null | undefined, isDefault?: boolean): string | null;
export function locationLabel(name: string | null | undefined, isDefault?: boolean): string | null {
  if (name == null) return null;
  if (name === SEEDED_DEFAULT_WAREHOUSE_NAME && isDefault !== false) return i18n.t('defaultWarehouse', { ns: 'common' });
  return name;
}
