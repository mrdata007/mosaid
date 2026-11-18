// The home grid as catalogued (00-global.md G-01): 33 tiles in the reference's order. In the replica build
// every app we have not built is drawn as a stub tile (white tile, our generic icon, the catalogue caption,
// inert) so gate 1 can check the 6-column wrap; the pilot build shows only the apps the person may open.
import type { AppHue, LabelKey } from './registry';

export interface CatalogueTile {
  /** Our app id when the app is built (the live tile takes this place), else a catalogue slug. */
  id: string;
  labelKey: LabelKey;
  hue: AppHue;
}

const HUES: AppHue[] = ['indigo', 'violet', 'blue', 'teal', 'pink', 'slate'];

const IDS = [
  'discussion', 'calendrier', 'todo', 'rendezVous', 'connaissances', 'contacts', 'crm', 'ventes',
  'tableauxDeBord', 'pointDeVente', 'comptabilite', 'documents', 'projet', 'feuillesDeTemps', 'planning', 'assistance',
  'sondages', 'achats', 'inventaire', 'fabrication', 'qualite', 'codeBarres', 'signature', 'employes', 'paie', 'presences',
  'recrutement', 'conges', 'notesDeFrais', 'whatsapp', 'iot', 'applications', 'parametres',
] as const;

export const CATALOGUE_TILES: readonly CatalogueTile[] = IDS.map((id, i) => ({
  id,
  labelKey: `shell:catalogueApps.${id}` as LabelKey,
  hue: HUES[i % HUES.length]!,
}));
