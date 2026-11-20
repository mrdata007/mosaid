// French text of the six automatic e-mails (design 2026-11-20 §2). DRAFT wording: Ali reads it before any
// company's master switch is turned on. Arabic is not rendered yet: a customer whose preferred language
// is 'ar' gets this French text until Ali has approved an Arabic version.
// Pure functions: every value comes in already chosen for ONE recipient (one customer's own documents),
// so a template can never mix two customers.

export interface Rendered {
  subject: string;
  text: string;
}

/** At most this many lines in any list, then "et N autres". */
export const MAX_LINES = 25;

/** One line, no control characters: a name can never add a header line or a fake line of text. */
export function oneLine(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Centimes (a bigint arrives from pg as a string) -> '1 234,50 MAD'. */
export function formatMad(centimes: number | string): string {
  const n = BigInt(centimes);
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const units = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const cents = (abs % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}${units},${cents} MAD`;
}

/** '2026-11-16' -> '16/11/2026'. */
export function formatDay(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

/** '2026-10' -> 'octobre 2026'. */
export function formatMonth(month: string): string {
  const [y, m] = month.split('-');
  return `${MONTHS[Number(m) - 1]} ${y}`;
}

function capped<T>(items: T[], line: (x: T) => string): string[] {
  const out = items.slice(0, MAX_LINES).map(line);
  if (items.length > MAX_LINES) out.push(`… et ${items.length - MAX_LINES} autres`);
  return out;
}

function customerFooter(company: string, unsubUrl: string): string[] {
  return [
    '',
    'Cordialement,',
    oneLine(company),
    '',
    'Si vous avez déjà réglé, merci de ne pas tenir compte de ce message.',
    `Pour ne plus recevoir ces e-mails automatiques : ${unsubUrl}`,
  ];
}

function memberFooter(unsubUrl: string): string[] {
  return ['', 'Envoyé automatiquement par Mosaid.', `Pour ne plus recevoir ce résumé : ${unsubUrl}`];
}

function done(subject: string, lines: string[]): Rendered {
  return { subject: oneLine(subject), text: `${lines.join('\n')}\n` };
}

// ---- C1 payment reminder ------------------------------------------------------------------------------

export interface C1Input {
  company: string;
  customer: string;
  level: 1 | 2 | 3;
  invoices: { number: string; due: string; openCentimes: string; overdueDays: number }[];
  unsubUrl: string;
}

export function renderC1(i: C1Input): Rendered {
  const co = oneLine(i.company);
  const subject = {
    1: `Rappel : facture(s) en attente de règlement - ${co}`,
    2: `Deuxième rappel : facture(s) échue(s) - ${co}`,
    3: `Dernier rappel avant relance : facture(s) échue(s) - ${co}`,
  }[i.level];
  const intro = {
    1: 'Sauf erreur de notre part, les factures suivantes ne sont pas encore réglées :',
    2: 'Nous revenons vers vous : les factures suivantes restent impayées malgré notre premier rappel :',
    3: 'Ceci est notre dernier rappel automatique. Les factures suivantes restent impayées :',
  }[i.level];
  const total = i.invoices.reduce((s, x) => s + BigInt(x.openCentimes), 0n);
  return done(subject, [
    `Bonjour ${oneLine(i.customer)},`,
    '',
    intro,
    '',
    ...capped(i.invoices, (x) => `- ${oneLine(x.number)} : ${formatMad(x.openCentimes)}, échéance le ${formatDay(x.due)} (${x.overdueDays} jours de retard)`),
    '',
    `Total restant dû : ${formatMad(total.toString())}`,
    '',
    i.level === 3
      ? 'Merci de régulariser ou de nous contacter rapidement en répondant à cet e-mail.'
      : 'Merci de procéder au règlement ou de nous contacter en répondant à cet e-mail.',
    ...customerFooter(i.company, i.unsubUrl),
  ]);
}

// ---- C2 quote follow-up ------------------------------------------------------------------------------

export interface C2Input {
  company: string;
  customer: string;
  step: 'd7' | 'exp';
  quoteNumber: string;
  quoteDate: string;
  validUntil: string | null;
  totalCentimes: string;
  unsubUrl: string;
}

export function renderC2(i: C2Input): Rendered {
  const co = oneLine(i.company);
  const q = oneLine(i.quoteNumber);
  const subject = i.step === 'd7' ? `Votre devis ${q} - ${co}` : `Votre devis ${q} arrive à échéance - ${co}`;
  const body =
    i.step === 'd7'
      ? [`Nous vous avons adressé le devis ${q} du ${formatDay(i.quoteDate)} d'un montant de ${formatMad(i.totalCentimes)} TTC.`, 'Avez-vous des questions ? Nous restons à votre disposition pour en discuter.']
      : [`Le devis ${q} d'un montant de ${formatMad(i.totalCentimes)} TTC est valable jusqu'au ${formatDay(i.validUntil ?? i.quoteDate)}.`, 'Pour le confirmer ou le faire évoluer, il vous suffit de répondre à cet e-mail.'];
  return done(subject, [
    `Bonjour ${oneLine(i.customer)},`,
    '',
    ...body,
    '',
    'Cordialement,',
    co,
    '',
    `Pour ne plus recevoir ces e-mails automatiques : ${i.unsubUrl}`,
  ]);
}

// ---- C3 monthly statement ----------------------------------------------------------------------------

export interface C3Input {
  company: string;
  customer: string;
  month: string;
  invoices: { number: string; date: string; due: string; totalCentimes: string; openCentimes: string }[];
  payments: { date: string; amountCentimes: string }[];
  balanceCentimes: string;
  unsubUrl: string;
}

export function renderC3(i: C3Input): Rendered {
  const co = oneLine(i.company);
  const month = formatMonth(i.month);
  return done(`Relevé de compte - ${month} - ${co}`, [
    `Bonjour ${oneLine(i.customer)},`,
    '',
    `Voici votre relevé de compte à la fin de ${month}.`,
    '',
    'Factures :',
    ...(i.invoices.length === 0
      ? ['- aucune']
      : capped(i.invoices, (x) => `- ${oneLine(x.number)} du ${formatDay(x.date)} : ${formatMad(x.totalCentimes)}, reste dû ${formatMad(x.openCentimes)} (échéance ${formatDay(x.due)})`)),
    '',
    `Règlements reçus en ${month} :`,
    ...(i.payments.length === 0 ? ['- aucun'] : capped(i.payments, (p) => `- ${formatDay(p.date)} : ${formatMad(p.amountCentimes)}`)),
    '',
    `Solde restant dû : ${formatMad(i.balanceCentimes)}`,
    ...customerFooter(i.company, i.unsubUrl),
  ]);
}

// ---- I1 owner summary --------------------------------------------------------------------------------

const KIND_LABEL: Record<string, string> = {
  c1_reminder: 'rappels de paiement',
  c2_quote: 'relances de devis',
  c3_statement: 'relevés de compte',
  m1_new: 'résumés des marchés',
  m2_deadlines: 'échéances des marchés',
  i1_owner: 'résumés quotidiens',
};

export interface I1Input {
  company: string;
  day: string;
  overdue: { customer: string; openCentimes: string; maxDays: number }[];
  noEmailOwing: number;
  optedOutOwing: { count: number; openCentimes: string };
  /** Customers who got the 3 reminders and still owe (no 4th is sent). */
  maxReached: number;
  sentYesterday: Record<string, number>;
  failed: number;
  unknown: number;
  queued: number;
  capped: boolean;
  unsubUrl: string;
}

export function renderI1(i: I1Input): Rendered {
  const sent = Object.entries(i.sentYesterday).filter(([, n]) => n > 0);
  const attention: string[] = [];
  const s = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  if (i.noEmailOwing > 0) attention.push(`- ${s(i.noEmailOwing, 'client qui doit', 'clients qui doivent')} de l'argent ${i.noEmailOwing === 1 ? 'est' : 'sont'} sans e-mail : aucun rappel ne part.`);
  if (i.optedOutOwing.count > 0) attention.push(`- ${s(i.optedOutOwing.count, 'client a refusé', 'clients ont refusé')} les e-mails et ${i.optedOutOwing.count === 1 ? 'doit' : 'doivent'} ${formatMad(i.optedOutOwing.openCentimes)} : à relancer vous-même.`);
  if (i.maxReached > 0) attention.push(`- ${s(i.maxReached, 'client a', 'clients ont')} déjà reçu 3 rappels sans payer : plus de rappel automatique, à relancer vous-même.`);
  if (i.failed > 0) attention.push(`- ${s(i.failed, 'e-mail en échec', 'e-mails en échec')}.`);
  if (i.unknown > 0) attention.push(`- ${s(i.unknown, 'e-mail au résultat inconnu', 'e-mails au résultat inconnu')} (délai dépassé) : vérifiez avant de renvoyer.`);
  if (i.capped) attention.push(`- Le plafond d'envois du jour est atteint : ${s(i.queued, 'e-mail attend', 'e-mails attendent')} le prochain envoi.`);
  return done(`Résumé du ${formatDay(i.day)} - ${oneLine(i.company)}`, [
    'Bonjour,',
    '',
    'Clients en retard de paiement :',
    ...(i.overdue.length === 0 ? ['- aucun'] : capped(i.overdue, (x) => `- ${oneLine(x.customer)} : ${formatMad(x.openCentimes)} (jusqu'à ${x.maxDays} jours de retard)`)),
    '',
    'E-mails envoyés hier :',
    ...(sent.length === 0 ? ['- aucun'] : sent.map(([k, n]) => `- ${n} ${KIND_LABEL[k] ?? k}`)),
    ...(attention.length > 0 ? ['', 'À regarder :', ...attention] : []),
    ...memberFooter(i.unsubUrl),
  ]);
}

// ---- M1 new notices and recommendations ----------------------------------------------------------------

export interface M1Input {
  company: string;
  person: string;
  notices: { reference: string; object: string; buyer: string; deadline: string | null; score: number; reasons: string[]; url: string }[];
  alerts: { label: string; newCount: number }[];
  unsubUrl: string;
}

export function renderM1(i: M1Input): Rendered {
  const alerts = i.alerts.filter((a) => a.newCount > 0);
  return done(`Marchés publics : ${i.notices.length} nouvel(s) avis recommandé(s) - ${oneLine(i.company)}`, [
    `Bonjour ${oneLine(i.person)},`,
    '',
    'Nouveaux avis recommandés pour votre entreprise :',
    ...(i.notices.length === 0
      ? ['- aucun']
      : capped(i.notices, (n) =>
          [
            `- ${oneLine(n.reference)} (${n.score}/100) : ${oneLine(n.object)}`,
            `  ${oneLine(n.buyer)}${n.deadline ? `, date limite ${formatDay(n.deadline)}` : ''}`,
            `  ${n.url}`,
          ].join('\n'),
        )),
    ...(alerts.length > 0 ? ['', 'Vos recherches enregistrées :', ...alerts.map((a) => `- ${oneLine(a.label)} : ${a.newCount} nouveau(x)`)] : []),
    ...memberFooter(i.unsubUrl),
  ]);
}

// ---- M2 deadlines this week --------------------------------------------------------------------------

export interface M2Input {
  company: string;
  person: string;
  items: { reference: string; object: string; buyer: string; deadline: string; url: string }[];
  unsubUrl: string;
}

export function renderM2(i: M2Input): Rendered {
  return done(`Marchés publics : dates limites de la semaine - ${oneLine(i.company)}`, [
    `Bonjour ${oneLine(i.person)},`,
    '',
    'Dates limites de cette semaine :',
    ...(i.items.length === 0
      ? ['- aucune']
      : capped(i.items, (n) => `- ${formatDay(n.deadline)} : ${oneLine(n.reference)}, ${oneLine(n.object)} (${oneLine(n.buyer)})\n  ${n.url}`)),
    ...memberFooter(i.unsubUrl),
  ]);
}
