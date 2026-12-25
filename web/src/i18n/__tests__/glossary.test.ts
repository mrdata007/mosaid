// One name per thing (docs/glossary/ui-terms.md): a banned word must not come back, and Arabic plurals stay complete.
import { describe, expect, it } from 'vitest';

type Tree = { [key: string]: string | Tree };
const load = (files: Record<string, unknown>) => Object.entries(files)
  .filter(([path]) => !/\/admin[^/]*\.json$/.test(path))
  .flatMap(([path, json]) => flat(json as Tree, `${path.split('/').pop()!.replace('.json', '')}:`));
function flat(tree: Tree, prefix: string): [string, string][] {
  return Object.entries(tree).flatMap(([key, value]) => typeof value === 'string'
    ? [[prefix + key, value] as [string, string]] : flat(value, `${prefix}${key}.`));
}
const fr = load(import.meta.glob('../fr/*.json', { eager: true, import: 'default' }));
const ar = load(import.meta.glob('../ar/*.json', { eager: true, import: 'default' }));

/** Printed document names and the procurement procedure keep "Bon de commande". */
const PRINTED = new Set([
  'achats:mail.orderIntro', 'achats:form.actions.emailPo', 'achats:form.actions.gear.print', 'achats:form.preview.doc',
  'ventes:commandeForm.preview.doc', 'ventes:send.titleOrder', 'marches:procedure.bon_de_commande', 'parametres:letterhead.help',
]);

const FRENCH: [RegExp, string][] = [
  [/montant (hors taxes|HT)\b/i, 'Total HT'],
  [/sous-total/i, 'Total HT'],
  [/reste à (payer|encaisser)|reste dû|restant dû/i, 'Montant dû'],
  [/bons? de commande/i, 'Commande client / Commande fournisseur'],
  // "article 193" and "art. 92" are articles of law.
  [/(?<!\{\{)\barticles?\b(?!\s*(\d|\{\{))/i, 'Produit'],
  [/^obligatoire\.?$/i, 'Ce champ est obligatoire.'],
];
const ARABIC: [RegExp, string][] = [
  [/ض\.ق\.م|القيمة المضافة/, 'TVA'],
  [/شامل(ة)? الضريبة/, 'مع الضريبة'],
  [/مقيّدة محاسبياً/, 'مقيّدة'],
  [/المجموع الفرعي/, 'المجموع دون ضريبة'],
  [/الباقي المستحق/, 'المبلغ المستحق'],
  [/سندات? ?(ال)?طلب/, 'طلبية'],
  [/(^|\s)(ال)?(صنف|أصناف)($|\s|[.:،])/, 'منتج'],
  [/الاستلامات$/, 'وصولات الاستلام'],
  [/لوائح (ال)?أسعار$/, 'لوائح الأثمان'],
];

/** « صنف » there means a class or a category, not a product. */
const CLASSES = new Set(['employes:pay.fields.payProfile', 'marches:pv.category', 'marches:qualifications.class', 'marches:reco.reason.qualification_class']);

const banned = (entries: [string, string][], rules: [RegExp, string][]) => entries
  .filter(([key]) => !PRINTED.has(key) && !CLASSES.has(key))
  .flatMap(([key, value]) => rules.filter(([rx]) => rx.test(value)).map(([, use]) => `${key} "${value}" -> ${use}`));

describe('glossary', () => {
  it('has no banned French word', () => { expect(banned(fr, FRENCH)).toEqual([]); });
  it('has no banned Arabic word', () => { expect(banned(ar, ARABIC)).toEqual([]); });

  it('gives every Arabic plural its six forms', () => {
    const keys = new Set(ar.map(([key]) => key));
    // A plural is a key with _one or _other whose text carries the count.
    const bases = new Set([...ar, ...fr].filter(([key, value]) => /_(one|other)$/.test(key)
      && (/\{\{(count|n)\b/.test(value) || keys.has(key.replace(/_(one|other)$/, '_one')))).map(([key]) => key.replace(/_(one|other)$/, '')));
    const missing = [...bases].flatMap((base) => ['zero', 'one', 'two', 'few', 'many', 'other']
      .map((form) => `${base}_${form}`).filter((key) => !keys.has(key)));
    expect(missing).toEqual([]);
  });
});
