// Calculateur — small shared pieces: the write runner (busy, refusal in words, refresh), money and quantity text, the
// phone breakpoint, a status chip (icon + word, never colour alone).
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../../api/errors';
import { meCompany } from '@erp/contract';
import { refreshAfterWrite, useOp } from '../../api/query';
import { formatMoney } from '../../i18n/format';
import { Shape, type Status } from '../../mosaid/Shape';

/** Is the company's stock valued TTC? Then the Base de prix (HT) is shown but its « Utiliser » buttons are hidden (M6). */
export function useStockValuedTtc(): boolean {
  const q = useOp(meCompany, {}, { retry: false });
  return q.data?.costBasis === 'ttc';
}

/** Phone layout below 768 px (the wizard); a table above. */
export function useIsPhone(): boolean {
  const q = '(max-width: 767px)';
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(q).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const m = window.matchMedia(q);
    const on = () => setPhone(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return phone;
}

export const KNOWN_ERRORS = new Set([
  'stale', 'calc_frozen', 'calc_linked', 'calc_lines_to_fix', 'calc_costs_missing', 'calc_nothing_to_show', 'calc_too_many_lines',
  'calc_margin_low', 'calc_basis_ttc', 'calc_list_vat_missing', 'calc_customer_changed', 'forbidden_role', 'not_found', 'invalid_amount', 'too_many', 'already_decided',
  'calc_budget_not_empty', 'calc_group_sections', 'calc_unit_unknown', 'calc_purchase_incomplete', 'calc_unallocated_cost', 'calc_project_required', 'no_estimate', 'budget_frozen', 'project_closed',
  'customer_required', 'invalid_input', 'invalid_quantity', 'expired_only', 'discount_over_limit', 'invalid_rate', 'invalid_event', 'duplicate_partner', 'invalid_ice',
]);

export function refusalCode(e: unknown): string {
  const code = e instanceof ApiFailure ? e.code : 'generic';
  return KNOWN_ERRORS.has(code) ? code : 'generic';
}

/** Runs a write: busy flag, the refusal in words, then the calc reads are asked again. */
const calcQueries = ['calc.', 'calc_rates.', 'calc_settings.', 'quotes.'] as const;

export function useCalcWrite(alsoRefresh?: readonly string[]) {
  const queries = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const run = useCallback(
    async <T,>(fn: () => Promise<T>): Promise<T | null> => {
      setBusy(true);
      setRefusal(null);
      try {
        const r = await fn();
        await refreshAfterWrite(queries, { only: alsoRefresh ? [...calcQueries, ...alsoRefresh] : calcQueries });
        return r;
      } catch (e) {
        setRefusal(refusalCode(e));
        if (refusalCode(e) === 'stale') await refreshAfterWrite(queries, { only: ['calc.'] });
        return null;
      } finally {
        setBusy(false);
      }
    },
    [queries, alsoRefresh],
  );
  return { busy, refusal, run, clear: () => setRefusal(null) };
}

export function Refusal({ code }: { code: string | null }) {
  const { t } = useTranslation('calc');
  if (!code) return null;
  return (
    <p className="o-calc-note" data-tone="danger" role="alert">
      {t(`errors.${code}` as 'errors.generic')}
    </p>
  );
}

/** Symbols drawn beside words (never alone): kept out of JSX text. */
export const SP = ' ';
export const WARN = '⚠ ';
export const DOT = '● ';
export const NO = '✖ ';
export const OK = '✔';
export const PCT = '%';
/** Joins pieces of a figure (numbers and their signs) outside JSX text. */
export const cat = (...parts: (string | number)[]): string => parts.join('');

export const money = (c: number | null | undefined): string => (c === null || c === undefined ? '—' : formatMoney(c));

/** The status of a calculation: Ventes' chip (.o-badge: light tint + shape + word, never colour alone). */
const CHIP: Record<string, { s: Status; tone?: string }> = {
  draft: { s: 'draft' },
  quoted: { s: 'info', tone: 'info' },
  sent: { s: 'info', tone: 'info' },
  won: { s: 'ok', tone: 'success' },
  lost: { s: 'danger', tone: 'danger' },
  expired: { s: 'warn', tone: 'warning' },
  cancelled: { s: 'draft' },
  abandoned: { s: 'draft' },
};

export function StatusChip({ status }: { status: string }) {
  const { t } = useTranslation('calc');
  const c = CHIP[status] ?? { s: 'draft' as Status };
  return (
    <span className="o-badge o-calc-status" data-s={c.s} data-tone={c.tone}>
      <Shape s={c.s} />
      {t(`status.${status}` as 'status.draft')}
    </span>
  );
}

/** A small part of the calculation (a picker, a hint list) could not be read: one plain sentence in place, not a big error
 * block that would say the whole calculation failed. */
export function PartError() {
  const { t } = useTranslation('calc');
  return (
    <p className="o-calc-note" data-tone="danger" role="alert">
      {t('errors.loadPartReload')}
    </p>
  );
}
