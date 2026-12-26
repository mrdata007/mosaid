import { i18n } from '../../i18n';
import type { Folder } from './logic';
import { subFolderLabel } from '../../i18n/seed-label';

export function folderLabel(folder: Pick<Folder, 'systemKey' | 'name'>): string {
  return folder.systemKey && i18n.language === 'ar' ? i18n.t(`systemFolders.${folder.systemKey}`, { ns: 'common' }) : subFolderLabel(folder.name);
}
