import { i18n } from '../../i18n';
import type { Folder } from './logic';
import { subFolderLabel } from '../../i18n/seed-label';

export function folderLabel(folder: Pick<Folder, 'systemKey' | 'name'>): string {
  return folder.systemKey && i18n.language === 'ar' ? i18n.t(`systemFolders.${folder.systemKey}`, { ns: 'common' }) : subFolderLabel(folder.name);
}

/** The French names the database gives its own folders (0064 and later). */
const BUILT_IN = {
  'Société': 'societe', Ventes: 'ventes', Achats: 'achats', RH: 'rh', Projets: 'projets', 'Marchés publics': 'marches', 'Marchés': 'marches',
  'Boîte de réception': 'inbox_classes', 'Pièces classées': 'inbox_classes', Chantiers: 'chantiers',
} as const;

/** A folder known only by its stored name (a file's row carries no system key). */
export function folderNameLabel(name: string): string {
  return i18n.language === 'ar' && Object.hasOwn(BUILT_IN, name) ? i18n.t(`systemFolders.${BUILT_IN[name as keyof typeof BUILT_IN]}`, { ns: 'common' }) : subFolderLabel(name);
}
