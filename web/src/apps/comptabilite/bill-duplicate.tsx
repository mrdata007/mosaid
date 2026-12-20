// FW2 (UX audit 2026-12-01, MOS-UX-007 / MOS-UX-016): a supplier's invoice number already used is said where it is
// typed, not only when the bill is confirmed. The server refuses to confirm a bill whose supplier, kind and number
// (case and spaces ignored) match a CONFIRMED one (bills.confirm: 409 duplicate_document), and a bill proposed with
// such a number waits "À compléter" (checkReason duplicate_document). This file only reads (bills.list, searched by
// the reference, exact): it never decides; the server's rule stays the only one.
// - duplicateRefHint: the line under "Référence de la facture" while it is typed (a posted bill: blocking words; another
//   draft: a softer note).
// - BillDuplicateNotice: on a saved open bill, the posted bill with the same number, a link to open it (the way out:
//   change the number, or Annuler la facture). No "Demander la vérification" then (billActions).
// - DuplicateBillDetail: under the refusal of Confirmer (409 duplicate_document), the bill that already carries it.
import { billsList, type OpOutput } from '@erp/contract';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { formatMoney } from '../../i18n/format';
import { usePermissions } from '../../shell/context';
import { formatDateValue } from '../../views/list/widgets';
import { BILL_PATH } from '../ventes/links';
import { billNumber } from './money';

type BillRow = OpOutput<typeof billsList>['rows'][number];

/** The server's comparison of two supplier references (0026: lower(btrim(...))). */
export const sameRef = (a: string | null, b: string | null): boolean =>
  a !== null && b !== null && a.trim() !== '' && a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The other bills of this supplier and kind carrying this number: `posted` = confirmed (the server refuses the
 * confirmation), `drafts` = still open (proposed / needs_check; the first one confirmed wins). Pure.
 */
export function duplicatesOf(
  rows: readonly BillRow[],
  bill: { id: string | null; supplierId: string | null; supplierRef: string | null; kind: BillRow['kind'] },
): { posted: BillRow[]; drafts: BillRow[] } {
  const same = rows.filter((r) => r.id !== bill.id && r.supplierId !== null && r.supplierId === bill.supplierId && r.kind === bill.kind && sameRef(r.supplierRef, bill.supplierRef));
  return {
    posted: same.filter((r) => r.status === 'confirmed'),
    drafts: same.filter((r) => r.status === 'proposed' || r.status === 'needs_check'),
  };
}

/** In Arabic, isolated left-to-right inside a sentence (a number or an amount never mirrors). */
const LRI = String.fromCharCode(0x2066);
const PDI = String.fromCharCode(0x2069);
const ltr = (s: string) => (i18n.language?.startsWith('ar') ? LRI + s + PDI : s);

/** "2026/0002 du 28/11/2026, 1 200,00 DH" (the bill's own figures, as the server sent them). */
export function billLabel(r: BillRow): string {
  const parts = [ltr(billNumber(r))];
  if (r.invoiceDate) parts.push(i18n.t('bills.duplicate.dated', { ns: 'compta', date: ltr(formatDateValue(r.invoiceDate)) }));
  const head = parts.join(' ');
  return r.totalCentimes === null ? head : i18n.t('bills.duplicate.withAmount', { ns: 'compta', bill: head, amount: ltr(formatMoney(r.totalCentimes)) });
}

const WAIT_MS = 400;

/** The typed value once the person stopped typing for a moment (no request per key). */
function useSettled(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (value === settled) return;
    const timer = window.setTimeout(() => setSettled(value), WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [value, settled]);
  return settled;
}

const LIST_INPUT = (ref: string) => ({
  filters: [] as [],
  groupBy: null,
  search: { field: 'reference' as const, text: ref },
  sort: { field: 'date' as const, dir: 'desc' as const },
  offset: 0,
  limit: 20,
  groupKey: null,
});

/** Hook: the duplicates of a supplier's number, read from bills.list (purchases.view). null while unknown. */
export function useBillDuplicates(bill: { id: string | null; supplierId: string | null; supplierRef: string; kind: BillRow['kind'] }): { posted: BillRow[]; drafts: BillRow[] } | null {
  const granted = usePermissions();
  const ref = useSettled(bill.supplierRef.trim());
  const on = granted.has('purchases.view') && bill.supplierId !== null && ref !== '';
  const q = useOp(billsList, LIST_INPUT(ref), { enabled: on });
  if (!on || !q.data) return null;
  return duplicatesOf(q.data.rows, { ...bill, supplierRef: ref });
}

/** FieldDef.useHint of "Référence de la facture": said while typing (hook). */
export function useDuplicateRefHint(
  d: { supplier: { value: string } | null; supplierRef: string },
  r: { id: string; kind: BillRow['kind']; status: string; supplierId?: string | null; supplierRef?: string | null } | null,
  kind: BillRow['kind'] = 'invoice',
): string | null {
  const open = r === null || r.status === 'proposed' || r.status === 'needs_check';
  const found = useBillDuplicates({ id: r?.id ?? null, supplierId: open ? (d.supplier?.value ?? null) : null, supplierRef: d.supplierRef, kind: r?.kind ?? kind });
  if (!found) return null;
  const first = found.posted[0];
  // C33: the saved number of a saved bill is already said by BillDuplicateNotice: not a second time under the field
  if (first && r !== null && r.supplierId === d.supplier?.value && sameRef(r.supplierRef ?? null, d.supplierRef)) return null;
  if (first) return i18n.t('bills.duplicate.postedHint', { ns: 'compta', bill: billLabel(first) });
  const draft = found.drafts[0];
  return draft ? i18n.t('bills.duplicate.draftHint', { ns: 'compta', bill: billLabel(draft) }) : null;
}

/** FormDef.notice of an open bill whose number is already posted for this supplier: the bill, a link, the way out. */
export function BillDuplicateNotice({ rec }: { rec: { id: string; kind: BillRow['kind']; status: string; supplierId: string | null; supplierRef: string | null } }) {
  const { t } = useTranslation('compta');
  const open = rec.status === 'proposed' || rec.status === 'needs_check';
  const found = useBillDuplicates({ id: rec.id, supplierId: open ? rec.supplierId : null, supplierRef: rec.supplierRef ?? '', kind: rec.kind });
  const first = found?.posted[0];
  if (!first) return null;
  return (
    <div className="o-form-banner" role="alert" data-tone="danger" data-testid="bill-duplicate">
      <p>{t('bills.duplicate.notice', { bill: billLabel(first) })}</p>
      <p>{t('bills.duplicate.way')}</p>
      <Link className="o-btn o-btn--secondary" to={`${BILL_PATH}/${first.id}`}>
        {t('bills.duplicate.open')}
      </Link>
    </div>
  );
}

/** ErrorDialog.detail of Confirmer refused with duplicate_document: the bill already posted with this number. */
export function DuplicateBillDetail({ rec, onClose, secondary }: { rec: { id: string; kind: BillRow['kind']; supplierId: string | null; supplierRef: string | null }; onClose?: () => void; secondary?: boolean }) {
  const { t } = useTranslation('compta');
  const found = useBillDuplicates({ id: rec.id, supplierId: rec.supplierId, supplierRef: rec.supplierRef ?? '', kind: rec.kind });
  const first = found?.posted[0];
  if (!first) return <p className="o-dialog__text">{t('bills.duplicate.way')}</p>;
  return (
    <div className="o-dialog__text" data-testid="bill-duplicate-detail">
      <p>{t('bills.duplicate.which', { bill: billLabel(first) })}</p>
      <Link className={secondary ? 'o-btn o-btn--secondary' : 'o-btn o-btn--primary'} to={`${BILL_PATH}/${first.id}`} onClick={() => onClose?.()}>
        {t('bills.duplicate.open')}
      </Link>
    </div>
  );
}
