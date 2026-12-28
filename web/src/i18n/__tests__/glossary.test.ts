// One name per thing (../GLOSSARY.md): a word of its "Not used" column must not come back, and Arabic plurals stay complete.
import { describe, expect, it } from 'vitest';
import { PORTAL_DICT } from '../../portal/i18n';

type Tree = { [key: string]: string | Tree };
const load = (files: Record<string, unknown>) => Object.entries(files)
  .flatMap(([path, json]) => flat(json as Tree, `${path.split('/').pop()!.replace('.json', '')}:`));
function flat(tree: Tree, prefix: string): [string, string][] {
  return Object.entries(tree).flatMap(([key, value]) => typeof value === 'string'
    ? [[prefix + key, value] as [string, string]] : flat(value, `${prefix}${key}.`));
}
// The customer portal keeps its own small dictionary (src/portal/i18n.ts).
const fr = [...load(import.meta.glob('../fr/*.json', { eager: true, import: 'default' })), ...flat({ ...PORTAL_DICT.fr }, 'portal:')];
const ar = [...load(import.meta.glob('../ar/*.json', { eager: true, import: 'default' })), ...flat({ ...PORTAL_DICT.ar }, 'portal:')];

/** Legal wording, key by key: each entry names the word it may keep. */
const EXCEPT: [RegExp, string[]][] = [
  // The printed document and the procurement procedure keep "Bon de commande" (the admin pages name the signed one).
  [/bons? de commande/i, [
    'achats:mail.orderIntro', 'achats:form.actions.emailPo', 'achats:form.actions.gear.print', 'achats:form.preview.doc',
    'ventes:commandeForm.preview.doc', 'ventes:send.titleOrder', 'marches:procedure.bon_de_commande', 'marches:filterSets.procedure.bon_de_commande',
    'parametres:letterhead.help', 'admin:onboarding.ownerPhoneHint', 'admin:onboarding.ownerWarn',
  ]],
  // The procurement procedure is a « سند طلب » in the law.
  [/سندات طلب/, ['marches:filterSets.procedure.bon_de_commande']],
  // « صنف » there means a class or a category, not a product.
  [/صنف/, ['employes:pay.fields.payProfile', 'marches:pv.category', 'marches:qualifications.class', 'marches:reco.reason.qualification_class']],
  // Payroll law: the employee's share and the labour-code fields of the payslip.
  [/أجير|أجراء/, [
    'accueil:cashWeeks.kind.payroll_ir', 'paie:fill.insurance', 'paie:payslip.field.employee_job',
    'paie:payslip.field.employee_hired_on', 'paie:reglages.current', 'paie:reglages.employee',
    'paie:reglages.problem.employee', 'paie:dts.verify', 'paie:reprise.field.cnssEmployeeCentimes',
    'paie:reprise.field.amoEmployeeCentimes', 'paie:reprise.field.cimrEmployeeCentimes',
    'paie:reprise.field.insuranceEmployeeCentimes',
  ]],
  // Sent to the customer, not a screen text (GLOSSARY.md, printed and sent words).
  [/solde antérieur|رصيد سابق/i, ['accueil:moneyReceivables.sentOpening']],
  [/دفعة مسبقة/, ['ventes:factureForm.depositPrintTitle']],
  // Accounts of the CGNC, and a bidder's « agréments ».
  [/اعتماد/, [
    'compta:books.lines.bilan_actif.32', 'marches:fields.agrements', 'marches:lots.agrements',
    'marches:notices.details.agrements', 'marches:notices.lots.qualification', 'marches:noticeAi.req.agrement_requis',
    // « لا يمكن اعتماده »: cannot be relied on, not an approval.
    'calc:errors.calc_basis_ttc',
  ]],
  // Proposed payments are refused by the person who records them, not sent back by a bank.
  [/rejet|رفض/i, ['compta:paiementsProposes.note', 'compta:paiementsProposes.noteReadOnly']],
  // The exchange rate is « سعر الصرف », the interest rate « سعر الفائدة ».
  [/سعر/, ['achats:measures.rate']],
];

const FRENCH: [RegExp, string][] = [
  [/montant (hors taxes|HT)\b/i, 'Total HT'],
  [/sous-total/i, 'Total HT'],
  [/reste à (payer|encaisser)|reste dû|restant dû|solde ouvert/i, 'Montant dû'],
  [/bons? de commande/i, 'Commande client / Commande fournisseur'],
  // "article 193" and "art. 92" are articles of law.
  [/(?<!\{\{)\barticles?\b(?!\s*(\d|\{\{))/i, 'Produit'],
  [/^obligatoire\.?$/i, 'Ce champ est obligatoire.'],
  [/fiches? de paie|bulletins? de salaire/i, 'Bulletin de paie'],
  [/partiellement réglée?/i, 'Partiellement payée'],
  [/courriel/i, 'e-mail'],
  [/solde antérieur/i, "Solde d'ouverture"],
  [/acheteurs? publics?/i, "Maître d'ouvrage"],
  // The total of an order or of a line.
  [/montant TTC (de la commande|de chaque ligne|sur chaque ligne)|^montant TTC de la commande/i, 'Total TTC'],
  // Names of technical standards nobody running a shop knows.
  [/E\.164|schéma XML|serveurs? MCP|PNG entrelacé/i, 'des mots de tous les jours'],
  // A cheque, an LCN or a payment the bank sends back is « impayé » (« Motif de rejet » stays).
  [/(chèques?|LCN|effets?|paiements?)\b[^.]*\brejet(é|ée|és|ées|er|te)\b|\brejets\b|(cas de|du|ce) rejet\b/i, 'Impayé'],
];
/** An Arabic word, with the joined article and prepositions, not inside another word. */
const word = (stem: string) => new RegExp(`(?<![\\u0621-\\u065f])(?:[وف]?[بكل]?(?:ال|لل)?)(?:${stem})(?![\\u0621-\\u065f])`);
const ARABIC: [RegExp, string][] = [
  [/ض\.ق\.م|القيمة المضافة/, 'TVA'],
  [/شامل(ة)? الضريبة/, 'مع الضريبة'],
  [/مقيّدة محاسبياً/, 'مقيّدة'],
  [/المجموع الفرعي/, 'المجموع دون ضريبة'],
  [/دون رسوم(?! التفعيل)/, 'دون ضريبة'],
  [/التسمية القانونية/, 'التسمية الاجتماعية'],
  [/الباقي المستحق|الباقي للأداء/, 'المبلغ المستحق'],
  [/رصيد سابق/, 'رصيد افتتاحي'],
  [/(?<!قابلة )للمراجعة|تمت المراجعة|تمت مراجعة|مراجعة الأجور/, 'التدقيق'],
  [/الموافق عليها|تمت الموافقة على/, 'المصادقة'],
  [/المشترون|مشتر(?:ي|\u064d) عمومي|مشترين عموميين/, 'صاحب المشروع'],
  [/سندات? ?(ال)?طلب/, 'طلبية'],
  [word('صنف|أصناف'), 'منتج'],
  [word('منتوج|منتوجات'), 'منتج'],
  [word('استلامات'), 'وصولات الاستلام'],
  [word('إيصال|إيصالات'), 'وصل'],
  [/لوائح (ال)?أسعار/, 'لوائح الأثمان'],
  [word('مستند|مستندات|مستندا|مستنداتك|مستنداتكم'), 'وثيقة / وثائق'],
  [/عرض (ال)?(سعر|أسعار)/, 'عرض أثمان'],
  [word('سعر|سعرا|أسعار|سعره|سعرها|أسعاركم|أسعارك'), 'ثمن / أثمان'],
  [/دفعة مسبقة|دفعات مسبقة/, 'تسبيق'],
  [word('إقرار|إقرارات'), 'تصريح'],
  [/(كشف|بيان) (ال)?أجر(?![\u0621-\u065f])/, 'قسيمة الأجر'],
  [word('عميل|عملاء'), 'زبون'],
  [word('مدفوع|مدفوعة|مدفوعات'), 'مؤدى / أداء'],
  [word('معتمد|معتمدة|اعتماد|اعتماده|اعتمادها|تصديق'), 'المصادقة'],
  [word('مرشح|مرشحات'), 'تصفية / عوامل التصفية'],
  [word('باقة|باقات'), 'الصيغة'],
  [word('أجير|أجراء|أجيرا'), 'موظف'],
  [word('أسطر|أسطرا'), 'سطور'],
  [/(ورقة|بطاقة) (ال)?ولوج|ورقة (ال)?دخول/, 'بطاقة الدخول'],
  [word('يوليو|أغسطس|سبتمبر|نوفمبر|ديسمبر'), 'يوليوز، غشت، شتنبر، نونبر، دجنبر'],
  // « للتحقق من » is the verb; on its own it is the status « À vérifier ».
  [/للتحقق(?!\s*من)|قيد التدقيق/, 'للتدقيق'],
  [/المبلغ مع الضريبة (للطلبية|لكل سطر|في كل سطر)/, 'المجموع مع الضريبة'],
  [/(شيك|كمبيالة|شيكات|كمبيالات|أداء|الأداء)[^.]*(مرفوض|المرفوضة|رفض)|حال(ة)? الرفض|حالات الرفض/, 'غير مؤدى'],
];

const banned = (entries: [string, string][], rules: [RegExp, string][]) => entries
  .flatMap(([key, value]) => rules
    // An exception covers a rule when its own word is what the rule found.
    .filter(([rx]) => rx.test(value) && !EXCEPT.some(([kept, keys]) => keys.includes(key) && kept.test(value.match(rx)![0])))
    .map(([, use]) => `${key} "${value}" -> ${use}`));

/** Where the French says this, exactly, the Arabic says that. */
const SAME: [string, string][] = [['Désignation', 'البيان'], ['Total TTC', 'المجموع مع الضريبة'], ['À vérifier', 'للتدقيق']];
/** The same French for another thing: a recovery address waiting for its owner's answer. */
const OTHER = ['parametres:recovery.pending'];
/** The same thing, key by key: its French and Arabic names. */
const NAMED: [string, string, string[]][] = [
  ['Désignation', 'البيان', ['ventes:devisForm.line.description', 'ventes:commandeForm.line.description', 'ventes:factureForm.line.description',
    'achats:form.line.description', 'inbox:item.lines.description', 'verification:bill.description', 'compta:bills.line.description']],
  ['Total TTC', 'المجموع مع الضريبة', ['inbox:col.total', 'compta:books.vat.ttc', 'inventaire:picking.lines.total', 'verification:bill.lineTtc']],
  ['Impayé', 'غير مؤدى', ['compta:paiements.status.bounced', 'compta:portefeuille.status.bounced', 'views:chatter.statuses.bounced',
    'views:chatter.recordStatus.payment.bounced', 'compta:emis.status.rejected']],
  ['Total TTC', 'المجموع مع الضريبة', ['ventes:factureForm.totals.gross']],
];

describe('glossary', () => {
  it('names a thing the same way in both languages', () => {
    const inArabic = new Map(ar);
    const inFrench = new Map(fr);
    expect(fr.flatMap(([key, value]) => SAME.filter(([f, a]) => value === f && inArabic.get(key) !== a && !OTHER.includes(key)).map(([, a]) => `${key} -> ${a}`))).toEqual([]);
    expect(NAMED.flatMap(([f, a, keys]) => keys.filter((key) => inFrench.get(key) !== f || inArabic.get(key) !== a))).toEqual([]);
  });
  it('has no banned French word', () => { expect(banned(fr, FRENCH)).toEqual([]); });
  it('has no banned Arabic word', () => { expect(banned(ar, ARABIC)).toEqual([]); });

  it('keeps only exceptions that are still needed', () => {
    const texts = new Map<string, string>();
    for (const [key, value] of [...fr, ...ar]) texts.set(key, `${texts.get(key) ?? ''} ${value}`);
    const stale = EXCEPT.flatMap(([rx, keys]) => keys.filter((key) => !rx.test(texts.get(key) ?? '')));
    expect(stale).toEqual([]);
  });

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
