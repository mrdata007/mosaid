// F2: Home groups the tiles by what the work is about; each domain has one hue. An app not listed goes to "office".
import type { AppDef, AppHue } from '../apps/registry';

export const HOME_DOMAINS = [
  { id: 'sales', hue: 'indigo', apps: ['ventes', 'crm', 'contacts', 'marches'] },
  { id: 'money', hue: 'teal', apps: ['finance', 'comptabilite', 'calculateur'] },
  { id: 'stock', hue: 'blue', apps: ['achats', 'inventaire', 'fabrication'] },
  { id: 'work', hue: 'pink', apps: ['projet', 'chantiers', 'poste'] },
  { id: 'team', hue: 'violet', apps: ['employes', 'paie', 'pointage'] },
  { id: 'office', hue: 'slate', apps: ['messages', 'inbox', 'capture', 'documents', 'verification', 'parametres'] },
] as const satisfies readonly { id: string; hue: AppHue; apps: readonly string[] }[];

/** Up to this many tiles stay in one list: headings over one or two tiles would only add reading. */
export const FLAT_MAX = 6;

const domainOf = (appId: string) =>
  HOME_DOMAINS.find((d) => (d.apps as readonly string[]).includes(appId)) ?? HOME_DOMAINS[HOME_DOMAINS.length - 1]!;

export const domainHue = (appId: string): AppHue => domainOf(appId).hue;

/** Accueil is the overview of all of them: it stays first, above the headings. */
export const LEAD_APP = 'accueil';

/** The domains that have at least one of these apps, in the fixed order; app order inside a domain is kept. */
export function groupByDomain(apps: readonly AppDef[]) {
  return HOME_DOMAINS.map((d) => ({ id: d.id, apps: apps.filter((a) => a.id !== LEAD_APP && domainOf(a.id).id === d.id) })).filter((g) => g.apps.length > 0);
}
