// The control panel's gear (catalogue G-08), live when the list has an import target the caller may use:
// "Importer des enregistrements" (Odoo's words) and "Imports récents". Both are addresses on the same action
// (route.ts), so a reload keeps the screen and the back button returns to the list with its filters.
// On a record page (price list, tender) the form's gear gets importAction(): it opens the same screen with
// the record's id as the target's option.
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import type { LabelKey } from '../../apps/registry';
import { usePermissions } from '../../shell/context';
import { Dropdown } from '../Dropdown';
import type { FormAction } from '../form/types';
import { GearIcon } from '../icons';
import { canImport, IMPORT_CODE, targetMeta } from './access';
import { importHref, loadImportRoute } from './route';

export function ImportGear({ target }: { target: string | undefined }) {
  const { t } = useTranslation('views');
  const granted = usePermissions();
  const location = useLocation();
  const navigate = useNavigate();
  if (!canImport(granted, target)) return null;
  return (
    <Dropdown label={t('import.gear')} button={<GearIcon />} buttonClassName="o-cp__gear" menuClassName="o-menu">
      {(close) => (
        <>
          {(['new', 'recent'] as const).map((v) => (
            <button
              key={v}
              type="button"
              role="menuitem"
              className="o-menu__item"
              onClick={() => {
                close();
                // the screen's chunk first: the address moves once it can be drawn
                void loadImportRoute().then(() => navigate(importHref(location.search, v)));
              }}
            >
              {t(v === 'new' ? 'import.menu' : 'import.recent')}
            </button>
          ))}
        </>
      )}
    </Dropdown>
  );
}

/** Opens the import screen of `target` on this record (a "dialog" that only moves the address). One component per target and value. */
const openers = new Map<string, (p: { onClose: () => void }) => null>();
function opener(target: string, value: 'new' | 'recent') {
  const known = openers.get(`${target}|${value}`);
  if (known) return known;
  const made = function OpenImport({ onClose }: { onClose: () => void }) {
    const navigate = useNavigate();
    const location = useLocation();
    useEffect(() => {
      onClose();
      void loadImportRoute().then(() => navigate(importHref(location.search, value, target)));
      // once, when the gear item is chosen
      // oxlint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return null;
  };
  openers.set(`${target}|${value}`, made);
  return made;
}

/**
 * The form gear's "Importer" for a record target (price_rules on a price list, tender_lines on a tender):
 * drawn when the caller holds data.import + the target's codes; nothing while the target is not built.
 */
export function importActions<R>(target: string): FormAction<R>[] {
  const meta = targetMeta(target);
  if (!meta) return [];
  const all = [IMPORT_CODE, ...meta.needs] as FormAction<R>['needs'];
  return [
    { id: `import-${target}`, labelKey: 'views:import.menu' as LabelKey, needs: all, dialog: opener(target, 'new') },
    { id: `import-${target}-recent`, labelKey: 'views:import.recent' as LabelKey, needs: all, dialog: opener(target, 'recent') },
  ];
}
