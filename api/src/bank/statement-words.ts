// The words of a bank statement file, in French and Arabic: its headings, its « Sens » column, and the lines that carry a balance or a
// total instead of an operation. A word that is not here costs the person a clear message (statement.ts), never a wrong amount.
import { normHeader } from '@erp/contract';

const LINKS = new Set(['a', 'au', 'd', 'de', 'des', 'du', 'en', 'l', 'la', 'le', 'les', 'mad', 'dh', 'dhs', 'dirham', 'درهم', 'بالدرهم', 'مغربي']);

/** The words that carry the meaning. Accents, capitals, « de l' », the plural, the Arabic article and the currency do not count:
 *  « Débits (MAD) » is « Débit », « Date de l'opération » is « Date opération ». Another currency does: « Débit EUR » is not « Débit ». */
function words(text: string): string[] {
  return normHeader(text).replace(/ ?\/ ?/g, '/').split(' ')
    .map(word => word.replace(/^ال(?=..)/, '').replace(/([a-z]{3})s$/, '$1'))
    .filter(word => word && !LINKS.has(word));
}

const HEADINGS = {
  // never the value date: a file that gives only that one is refused
  date: ['Date', 'Date opération', 'Date op', 'Date opér', 'Date comptable', 'Date comptabilisation', 'Date écriture', 'Date mouvement', 'Date transaction',
    'التاريخ', 'تاريخ العملية', 'تاريخ الحركة', 'تاريخ المعاملة', 'تاريخ القيد'],
  label: ['Libellé', 'Libellé opération', 'Description', 'Désignation', 'Intitulé', 'البيان', 'بيان العملية', 'الوصف'],
  /** The label too, when the file has no column of the line above. */
  nature: ['Opération', 'Nature', 'Nature opération', 'Détail', 'Détail opération', 'Motif', 'العملية', 'طبيعة العملية', 'التفاصيل'],
  debit: ['Débit', 'Débiteur', 'Montant débit', 'Montant débiteur', 'Mouvement débit', 'Mouvement débiteur',
    'مدين', 'مبلغ مدين', 'مبالغ مدينة', 'حركة مدينة', 'حركات مدينة'],
  credit: ['Crédit', 'Créditeur', 'Montant crédit', 'Montant créditeur', 'Mouvement crédit', 'Mouvement créditeur',
    'دائن', 'مبلغ دائن', 'مبالغ دائنة', 'حركة دائنة', 'حركات دائنة'],
  amount: ['Montant', 'Montant opération', 'Montant mouvement', 'Montant transaction', 'المبلغ', 'مبلغ العملية'],
  direction: ['Sens', 'Sens opération', 'Sens mouvement', 'Sens écriture', 'Code sens', 'Signe', 'D/C', 'C/D', 'Débit/Crédit', 'Crédit/Débit', 'Débit ou crédit',
    'الاتجاه', 'اتجاه العملية', 'مدين/دائن', 'دائن/مدين'],
  currency: ['Devise', 'Code devise', 'Currency', 'Monnaie', 'العملة'],
  balance: ['Solde', 'Solde après opération', 'Solde progressif', 'الرصيد', 'الرصيد بعد العملية'],
};
export type Field = keyof typeof HEADINGS;
const FIELDS = new Map(Object.entries(HEADINGS).flatMap(([field, headings]) => headings.map(h => [words(h).join(' '), field as Field] as const)));

/** What a column holds, from its heading. */
export const fieldOf = (heading: string): Field | undefined => FIELDS.get(words(heading).join(' '));

const OUT = new Set(['D', 'DB', 'Débit', 'Débiteur', 'مدين'].map(normHeader));
const IN = new Set(['C', 'CR', 'Crédit', 'Créditeur', 'دائن'].map(normHeader));

/** A « Sens » cell: money out of the account, money in, or null when it does not say. */
export function direction(text: string): 'out' | 'in' | null {
  const word = normHeader(text).replace(/^ال/, '');
  if (OUT.has(word) || text === '-') return 'out';
  return IN.has(word) || text === '+' ? 'in' : null;
}

/** The only money the books take: « MAD », « DH », « Dirhams », « درهم », « د.م. ». */
export const isDirham = (text: string) => /^(mad|dhs?|dirhams?|درهم|دم)$/.test(normHeader(text));

const CARRIED = new Set(words('solde total totaux s/total report reporter cumul رصيد مجموع إجمالي'));
const CARRIED_SURE = new Set(words(
  'précédent antérieur initial final ancien nouveau départ début ouverture clôture fin période reporté créditeur débiteur mouvement général sous page ' +
  'faveur relevé extrait veille disponible comptable ' +
  'سابق أولي افتتاحي نهائي ختامي جديد قديم حالي مدين دائن مدينة دائنة حركات عام صفحة مرحل بداية نهاية مدة فترة كشف'));
const CARRIED_FILL = new Set(words(
  'crédit débit compte courant opération jour mois date valeur votre notre et ' +
  'janvier février mars avril mai juin juillet août septembre octobre novembre décembre ' +
  'في إلى من بتاريخ يوم شهر حساب جاري عمليات ' +
  'يناير فبراير مارس أبريل ماي يونيو يوليوز غشت شتنبر أكتوبر نونبر دجنبر'));

/** Does the text say a balance or a total (« SOLDE PRECEDENT », « TOTAL DES MOUVEMENTS », « SOLDE AU 30/11/2026 »)? All its words must:
 *  « SOLDE FACTURE 12 » and « TOTAL MAROC » are operations. 'maybe': the words alone do not tell (« TOTAL » is a petrol station too,
 *  « SOLDE CREDIT » a loan paid off, « SOLDE DECEMBRE » the rest of a salary). */
export function balanceWords(text: string): 'sure' | 'maybe' | null {
  const all = words(text);
  const carried = all.filter(word => CARRIED.has(word)).length;
  if (!carried || !all.every(word => CARRIED.has(word) || CARRIED_SURE.has(word) || CARRIED_FILL.has(word) || /^[\d/]+$/.test(word))) return null;
  const atDate = /(solde|رصيد).* (au|في|بتاريخ) \d/.test(normHeader(text));
  return carried > 1 || atDate || all.some(word => CARRIED_SURE.has(word)) ? 'sure' : 'maybe';
}
