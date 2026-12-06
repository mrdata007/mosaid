// The short message of "Envoyer par e-mail" (quote or invoice), French and Arabic. A starting text the person edits:
// the words are here (not in i18n) because the dialog fills BOTH languages, whatever the screen's own language is.
// Western digits only (the number is printed as the database gives it).
export type SendKind = 'quote' | 'invoice';
export type SendLang = 'fr' | 'ar';

interface Facts {
  customer: string;
  company: string;
  /** The printed number; null on a draft quote (it gets its number when it is sent). */
  number: string | null;
}

const WORD: Record<SendLang, Record<SendKind, string>> = {
  fr: { quote: 'notre devis', invoice: 'notre facture' },
  ar: { quote: 'عرض الأثمان', invoice: 'فاتورتنا' },
};

export function defaultSendMessage(kind: SendKind, lang: SendLang, f: Facts): string {
  const what = f.number ? `${WORD[lang][kind]} ${f.number}` : WORD[lang][kind];
  if (lang === 'ar') {
    return [`السلام عليكم ${f.customer}،`, '', `تجدون في المرفق ${what}.`, 'نحن رهن إشارتكم لأي سؤال.', '', 'مع أطيب التحيات،', f.company].join('\n');
  }
  return [`Bonjour ${f.customer},`, '', `Veuillez trouver ci-joint ${what}.`, 'Nous restons à votre disposition pour toute question.', '', 'Cordialement,', f.company].join('\n');
}
