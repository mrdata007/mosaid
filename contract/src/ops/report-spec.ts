// What the written assistant can put in a report: the model only fills in a ReportSpec (what, grouped by, from, to, a name).
// Apart from sentence-reports.ts because every screen loads the chat's shapes, and none of the reads.
import { z } from 'zod';

/** What can be reported -> how it can be grouped; the first is used when the sentence does not say. */
export const REPORTS = {
  sales: ['customer', 'month'],
  orders: ['customer', 'salesperson', 'month'],
  quotes: ['customer', 'month'],
  purchase_orders: ['supplier', 'month'],
  bills: ['supplier', 'month'],
  expenses: ['category', 'supplier', 'month'],
  unpaid_customers: ['customer'],
  unpaid_suppliers: ['supplier'],
} as const;
export type ReportSubject = keyof typeof REPORTS;
export const REPORT_SUBJECTS = Object.keys(REPORTS) as [ReportSubject, ...ReportSubject[]];
export const REPORT_GROUPS = ['customer', 'supplier', 'category', 'salesperson', 'month'] as const;
export type ReportGroup = (typeof REPORT_GROUPS)[number];

type Words = { fr: string; ar: string };
/** Said the same on the card, in the Excel sheet and in the PDF. */
export const REPORT_TITLES: Record<ReportSubject, Words> = {
  sales: { fr: 'Ventes facturées', ar: 'المبيعات المفوترة' },
  orders: { fr: 'Commandes clients', ar: 'طلبيات الزبناء' },
  quotes: { fr: 'Devis', ar: 'عروض الأثمان' },
  purchase_orders: { fr: 'Bons de commande', ar: 'سندات الطلب' },
  bills: { fr: 'Factures fournisseurs', ar: 'فواتير الموردين' },
  expenses: { fr: 'Dépenses', ar: 'المصاريف' },
  unpaid_customers: { fr: 'Dû par les clients', ar: 'المستحق على الزبناء' },
  unpaid_suppliers: { fr: 'Dû aux fournisseurs', ar: 'المستحق للموردين' },
};
export const REPORT_GROUP_WORDS: Record<ReportGroup, Words> = {
  customer: { fr: 'Client', ar: 'الزبون' },
  supplier: { fr: 'Fournisseur', ar: 'المورد' },
  category: { fr: 'Catégorie', ar: 'الفئة' },
  salesperson: { fr: 'Vendeur', ar: 'البائع' },
  month: { fr: 'Mois', ar: 'الشهر' },
};
export const reportTitle = (s: Pick<ReportSpec, 'subject' | 'by'>, lang: 'fr' | 'ar'): string =>
  lang === 'ar' ? `${REPORT_TITLES[s.subject].ar} حسب ${REPORT_GROUP_WORDS[s.by].ar}` : `${REPORT_TITLES[s.subject].fr} par ${REPORT_GROUP_WORDS[s.by].fr.toLowerCase()}`;

/** Unpaid amounts are as of today: they take no period. */
export const reportHasPeriod = (s: ReportSubject): boolean => s !== 'unpaid_customers' && s !== 'unpaid_suppliers';

export const ReportSpec = z
  .strictObject({
    subject: z.enum(REPORT_SUBJECTS),
    by: z.enum(REPORT_GROUPS),
    /** Both ends kept; null = no limit on that side. */
    from: z.iso.date().nullable(),
    to: z.iso.date().nullable(),
    /** The customer's or supplier's name, contains; '' = all. */
    name: z.string().trim().max(100),
  })
  .refine((v) => (REPORTS[v.subject] as readonly string[]).includes(v.by), { message: 'by' })
  .refine((v) => v.from === null || v.to === null || v.from <= v.to, { message: 'period' })
  .refine((v) => reportHasPeriod(v.subject) || (v.from === null && v.to === null), { message: 'no_period' });
export type ReportSpec = z.infer<typeof ReportSpec>;
