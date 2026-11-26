// VAT 2026 (finance law 2024, DGI note circulaire 737): from 2026-01-01 the Moroccan VAT rates are
// 20 % and 10 %, plus exempt / 0 %. 7 % and 14 % stay only on documents dated before 2026 (history),
// and on a credit note of such an invoice. The server refuses them ('vat_rate_retired', migration
// 0650); these helpers hide them in the rate pickers and warn on documents that still carry them.
import type { ComponentType } from 'react';
import { useTranslation } from 'react-i18next';
import type { Option } from '../../views/form/types';

/** Rates (basis points) gone for operations dated from VAT_2026_START. */
export const RETIRED_RATES: readonly number[] = [700, 1400];
export const VAT_2026_START = '2026-01-01';

/** Today as YYYY-MM-DD in Morocco (the date a document without one will get). */
export function todayMorocco(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** Is this rate retired on this date? A missing date means today. */
export function isRetiredRate(rateBp: number | string | null | undefined, date: string | null | undefined, today = todayMorocco()): boolean {
  if (rateBp === null || rateBp === undefined || rateBp === '') return false;
  return RETIRED_RATES.includes(Number(rateBp)) && (date || today) >= VAT_2026_START;
}

/**
 * The picker's choices for a document dated `date`: 7 % / 14 % hidden from 2026, unless `creditOfDate`
 * (the corrected invoice's date of a credit note) is before 2026. `keep`: the line's own rate, always
 * kept so a saved line still reads its rate (the banner then asks to change it).
 */
export function vatOptionsFor(
  options: readonly Option[],
  date: string | null | undefined,
  opts: { creditOfDate?: string | null; keep?: string | null; today?: string } = {},
): Option[] {
  const today = opts.today ?? todayMorocco();
  if (opts.creditOfDate && opts.creditOfDate < VAT_2026_START) return [...options];
  return options.filter((o) => o.value === opts.keep || !isRetiredRate(o.value, date, today));
}

export interface VatDoc {
  kind?: string;
  /** The document's own date (null on a draft: today). */
  date: string | null;
  /** Only drafts get the banner (a posted document is history). */
  draft: boolean;
  lines: readonly { vatRateBp: number | null }[];
}

/** A draft dated from 2026 (not an opening item nor a credit note) with a 7 % / 14 % line. */
export function hasRetiredRate(doc: VatDoc, today = todayMorocco()): boolean {
  if (!doc.draft || doc.kind === 'opening' || doc.kind === 'credit_note') return false;
  return doc.lines.some((l) => isRetiredRate(l.vatRateBp, doc.date, today));
}

/** The orange line on a sales draft: posting will be refused until the rate is 10 % or 20 %. */
export function SalesVatRetiredNotice({ doc }: { doc: VatDoc }) {
  const { t } = useTranslation('ventes');
  if (!hasRetiredRate(doc)) return null;
  return (
    <div className="o-form-banner" role="status" data-tone="warning">
      <p>{t('vat2026.salesBanner')}</p>
    </div>
  );
}

/** Supplier bill: a warning only (the supplier's invoice is what it is), never a refusal. */
export function supplierBillRetiredRate(bill: { invoiceDate: string | null; lines: readonly { vatRateBp: number | null }[] }): boolean {
  // a bill without a date says nothing yet: only a bill dated from 2026
  return bill.invoiceDate !== null && bill.lines.some((l) => isRetiredRate(l.vatRateBp, bill.invoiceDate));
}

/** FormDef.notice of the supplier bill form (warning only). */
export function SupplierBillRetiredNotice({ rec }: { rec: { invoiceDate: string | null; lines: readonly { vatRateBp: number | null }[] } }) {
  const { t } = useTranslation('ventes');
  if (!supplierBillRetiredRate(rec)) return null;
  return (
    <div className="o-form-banner" role="status" data-tone="warning">
      <p>{t('vat2026.supplierWarning')}</p>
    </div>
  );
}

/** A notice component for a form's record, read through `toDoc`. */
export function salesVatNotice<R>(toDoc: (rec: R) => VatDoc): ComponentType<{ rec: R }> {
  function VatNotice({ rec }: { rec: R }) {
    return <SalesVatRetiredNotice doc={toDoc(rec)} />;
  }
  return VatNotice;
}

/** FormDef.notice: the form's own notice (if any) followed by the VAT 2026 one. */
export function withVatNotice<R>(Own: ComponentType<{ rec: R }> | null, Vat: ComponentType<{ rec: R }>): ComponentType<{ rec: R }> {
  function Notices({ rec }: { rec: R }) {
    return (
      <>
        {Own && <Own rec={rec} />}
        <Vat rec={rec} />
      </>
    );
  }
  return Notices;
}
