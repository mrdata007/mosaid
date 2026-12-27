// One rule for every list's filters (UI audit round 10, L4): a filter names a set, so it takes its own
// plural word (a `filters` / `filterSets` key, never the status word of one record) that agrees with the
// gender of the list's noun. Gender is only partly mechanical: a French participle shows it, Arabic does not.
import { beforeAll, expect, it } from 'vitest';
import { APPS } from '../../apps/registry';
import type { SearchDef } from '../../views/search/model';
import { i18n, loadArabicNamespace } from '..';

const mods = import.meta.glob(['../../apps/**/*.{ts,tsx}', '!../../apps/**/__tests__/**', '!../../apps/**/*.test.*', '!../../apps/**/*fixtures*'], { eager: true }) as Record<string, object>;

interface Entry { list: string; id: string; key: string }
const entries: Entry[] = [];

beforeAll(async () => {
  const seen = new Set<unknown>();
  const walk = (v: unknown, path: string, depth: number) => {
    if (!v || typeof v !== 'object' || seen.has(v) || depth > 9) return;
    seen.add(v);
    const def = v as Partial<SearchDef>;
    if (Array.isArray(def.filters) && Array.isArray(def.groupBys)) {
      for (const f of def.filters) if (!f.stub) entries.push({ list: path, id: f.id, key: f.labelKey });
    }
    for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`, depth + 1);
  };
  for (const a of APPS) if (a.loadScreens) walk(await a.loadScreens(), a.id, 0);
  for (const [file, m] of Object.entries(mods)) walk(m, file.replace('../../apps/', ''), 0);
  for (const ns of new Set(entries.map((e) => e.key.split(':')[0]!))) await loadArabicNamespace(ns as never);
}, 60_000);

// Lists whose noun is feminine in French (commandes, factures, opportunités, tâches, réceptions…); the others are masculine.
const FEMININE = /(commandes|bons\.|factures|demandes|pipeline|mes-activites|prevision|crm\.analyse|taches|TASK_SEARCH|receptions|livraisons\.|remises|feuilles|a-valider|LINE_SEARCH|cautions|factures-fournisseurs|listes-prix|pieces)/;
/** Words that name a set without being plural: a mass noun, a place, a phrase ("En retard", "À facturer", "Sans vendeur"). */
const INVARIABLE = /^(À |En |Sans |Sous |Avec |Clôture |Suivi par |Expirent |Chevauchement |Afficher |Date |Pas encore |PIN )|^(Inventaire|Fabrication|LCN|Photo manquante|Étude|Préparation|Réception (provisoire|définitive))$/;

const french = (key: string) => String(i18n.getFixedT('fr')(key as never));

it('finds the filters of the lists', () => {
  expect(entries.length).toBeGreaterThan(200);
});

it('has a text in both languages for every filter', () => {
  const bad = entries.filter((e) => !i18n.exists(e.key, { lng: 'fr' }) || !i18n.exists(e.key, { lng: 'ar' }));
  expect(bad.map((e) => `${e.list} ${e.id} ${e.key}`)).toEqual([]);
});

it('gives every filter its own set word, never the status of one record', () => {
  // a phrase ("À envoyer", "En retard") and the natures (already plural) read the same on one record and on a set
  const bad = entries.filter((e) => !/(filters|filterSets|Filters)\./i.test(e.key) && !/:nature\./.test(e.key) && !/^(À|En) /.test(french(e.key)));
  expect(bad.map((e) => `${e.list} ${e.id} ${e.key}`)).toEqual([]);
});

it('writes each French filter in the plural', () => {
  const bad = entries.filter((e) => {
    const word = french(e.key);
    return !INVARIABLE.test(word) && !word.replace(/\s*\(.*\)$/, '').split(' ').some((w) => /[sx]$/.test(w));
  });
  expect(bad.map((e) => `${e.list} ${e.id} ${french(e.key)}`)).toEqual([]);
});

it('agrees a French participle with the gender of the list', () => {
  // "Entrées" and "Sorties" are nouns, "Validées" agrees with the sheets ("feuilles de temps") the list shows
  const bad = entries.filter((e) => {
    const word = french(e.key);
    if (/^Mes |^(Entrées|Sorties)$/.test(word)) return false;
    return FEMININE.test(e.list) ? /(és|[^u]s envoyés|assignés)$/.test(word) : word.endsWith('ées');
  });
  expect(bad.map((e) => `${e.list} ${e.id} ${french(e.key)}`)).toEqual([]);
});

it('never puts the Arabic word of one masculine record on a set', () => {
  const ONE = ['مسودة', 'ملغى', 'مصادق عليه', 'مودع', 'مكتمل', 'مرسل', 'مُصادَق عليه', 'مقبول'];
  const bad = entries.filter((e) => ONE.some((w) => String(i18n.getFixedT('ar')(e.key as never)).endsWith(w)));
  expect(bad.map((e) => `${e.list} ${e.id} ${e.key}`)).toEqual([]);
});
