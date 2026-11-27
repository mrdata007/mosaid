// 0732 (GA-03, trade swarm 2026-11-26): receiving more than what is still open on an order line needs an explicit
// yes. One place for the question the three receiving screens ask (Inventaire receipt, Achats receipt, the order's
// "Recevoir les produits"): the lines beyond their order ("commandé 60, déjà reçu 0, vous recevez 999 (+939)"),
// "Corriger" (the default: nothing is sent) and "Recevoir quand même" (only this one sends receipts.post confirmOver).
// The database still decides (over_receipt_unconfirmed when the yes is missing).
import { i18n } from '../../i18n';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import type { ErrorDialog, FormAction } from '../../views/form/types';
import type { LabelKey } from '../registry';
import { OverReceiptRefusal, overLineText, type OverLine } from './receipt-lots';

const lk = (s: string) => `inventaire:receiptLots.${s}` as LabelKey;

/** The lines named one per row; none known (the server refused but no line reads over any more) = nothing drawn. */
export function OverLines({ lines }: { lines: readonly OverLine[] }) {
  if (lines.length === 0) return null;
  return (
    <ul className="o-over-receipt__lines" data-testid="over-receipt-lines">
      {lines.map((l) => (
        <li key={`${l.n}-${l.name}`}>{overLineText(l)}</li>
      ))}
    </ul>
  );
}

/** FormAction.errorDialogs detail: the lines the refusal carries. */
export function OverReceiptDetail({ error }: { rec: unknown; error?: unknown }) {
  const refusal = error instanceof OverReceiptRefusal ? error : null;
  return (
    <>
      {refusal?.stale && (
        <p className="o-dialog__text" role="status">
          {i18n.t('receiptLots.overStale', { ns: 'inventaire' })}
        </p>
      )}
      <OverLines lines={refusal?.lines ?? []} />
    </>
  );
}

/** The question of Valider on a receipt sheet (FormAction.errorDialogs.over_receipt_unconfirmed); `follow` sends the yes. */
export function overReceiptDialog<R>(follow: FormAction<R>): ErrorDialog<R> {
  return { titleKey: lk('overTitle'), bodyKey: lk('overBody'), detail: OverReceiptDetail, follow, closeKey: lk('overFix'), closePrimary: true };
}

/** The same question inside the order's "Recevoir les produits" dialog (shown in its place while asked). */
export function OverReceiptQuestion({ lines, stale, busy, onFix, onConfirm }: { lines: readonly OverLine[]; stale: boolean; busy: boolean; onFix: () => void; onConfirm: () => void }) {
  const label = useLabel();
  return (
    <Dialog
      title={label(lk('overTitle'))}
      onClose={onFix}
      buttons={[
        { label: label(lk('overFix')), primary: true, disabled: busy, onClick: onFix },
        { label: label(lk('overConfirm')), disabled: busy, onClick: onConfirm },
      ]}
    >
      {stale && (
        <p className="o-dialog__text" role="status">
          {i18n.t('receiptLots.overStale', { ns: 'inventaire' })}
        </p>
      )}
      <p className="o-dialog__text">{label(lk('overBody'))}</p>
      <OverLines lines={lines} />
    </Dialog>
  );
}
