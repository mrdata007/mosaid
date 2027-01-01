// The words of the assistant's alerts. Numbers only: a locked phone on a table names no customer, no amount and no tender.
// Arabic: "label: number", so that no sentence has to agree with a number.
export type Kind = 'business' | 'deadlines' | 'tenders';
export type Lang = 'fr' | 'ar';
/** `go`: what a tap opens (web/public/alerts-sw.js holds the addresses, never the server's answer). */
export interface AlertText {
  title: string;
  body: string;
  go: 'assistant' | 'deadlines' | 'tenders' | 'settings';
  /** The one tender (deadlines) or the one notice (tenders) the alert is about; several = none. */
  id?: string;
  lang: Lang;
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : 0);
const titled = (what: string, company: string) => `${what} · ${company}`;

export function helloText(lang: Lang, company: string): AlertText {
  return lang === 'ar'
    ? { title: titled('Mosaid', company), body: 'التنبيهات مفعّلة على هذا الجهاز.', go: 'settings', lang }
    : { title: titled('Mosaid', company), body: 'Les alertes sont activées sur cet appareil.', go: 'settings', lang };
}

export function alertOf(kind: Kind, facts: Record<string, unknown>, lang: Lang, company: string): AlertText {
  const ar = lang === 'ar';
  const fr = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  if (kind === 'business') {
    const [warnings, late, stock, papers] = [num(facts.warnings), num(facts.late), num(facts.stock), num(facts.papers)];
    const parts = ar
      ? [warnings && `عمليات يجب التحقق منها: ${warnings}`, late && `زبناء متأخرون عن الأداء: ${late}`, stock && `منتجات يجب طلبها: ${stock}`, papers && `وثائق يجب تجديدها: ${papers}`]
      : [
          warnings && fr(warnings, 'opération à vérifier', 'opérations à vérifier'),
          late && fr(late, 'client en retard de paiement', 'clients en retard de paiement'),
          stock && fr(stock, 'produit à commander', 'produits à commander'),
          papers && fr(papers, 'document à renouveler', 'documents à renouveler'),
        ];
    return { title: titled(ar ? 'للمتابعة اليوم' : 'À voir aujourd’hui', company), body: parts.filter(Boolean).join(ar ? '، ' : ', '), go: 'assistant', lang };
  }
  if (kind === 'deadlines') {
    const [in2, in7] = [num(facts.in2), num(facts.in7)];
    const parts = ar
      ? [in2 && `صفقات تنتهي خلال يومين: ${in2}`, in7 && `صفقات تنتهي خلال 7 أيام: ${in7}`]
      : [in2 && `${fr(in2, 'marché suivi', 'marchés suivis')} dans 2 jours`, in7 && `${fr(in7, 'marché suivi', 'marchés suivis')} dans 7 jours`];
    return {
      title: titled(ar ? 'آخر أجل للصفقات' : 'Date limite', company),
      body: parts.filter(Boolean).join(ar ? '، ' : ', '),
      go: 'deadlines',
      ...(typeof facts.tenderId === 'string' ? { id: facts.tenderId } : {}),
      lang,
    };
  }
  const n = num(facts.count);
  return {
    title: titled(ar ? 'صفقات جديدة' : 'Marchés publics', company),
    body: ar ? `صفقات جديدة تناسب شركتكم: ${n}` : fr(n, 'nouveau marché pour votre société', 'nouveaux marchés pour votre société'),
    go: 'tenders',
    ...(typeof facts.noticeId === 'string' ? { id: facts.noticeId } : {}),
    lang,
  };
}
