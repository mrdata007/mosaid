// Display-only (issue #369): the six activity types every company is seeded with (db/migrations/0045_chatter.sql) read in
// the interface language. The stored name is never changed. A type is recognised by its stable key (todo, call, ...)
// AND its exact seeded French name: a type the company renamed keeps its own name, and a type it added is shown as
// typed. Where a row carries no key (the CRM next-activity column), the exact seeded name alone is matched.
import { i18n } from '../../i18n';

const SEEDED_NAMES: Record<string, readonly string[]> = {
  todo: ['À faire'],
  call: ['Appeler'],
  meeting: ['Réunion'],
  email: ['Email', 'E-mail'],
  reminder: ['Rappel'],
  upload: ['Télécharger un document', 'Importer un document'],
};

type SeededKey = 'todo' | 'call' | 'meeting' | 'email' | 'reminder' | 'upload';

export function activityTypeLabel(name: string, key?: string | null): string {
  const found = (Object.keys(SEEDED_NAMES) as SeededKey[]).find((k) => SEEDED_NAMES[k]!.includes(name) && (key == null || key === k));
  return found ? i18n.t(`activityTypes.${found}`, { ns: 'common' }) : name;
}
