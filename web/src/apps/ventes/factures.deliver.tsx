// FW2 (UX audit 2026-12-01, MOS-UX-006): Confirmer refused with delivery_required (an invoice line with a stocked
// item, made from no order and no delivery note) used to say "Des articles ne sont pas encore livrés" and nothing else.
// The refusal's dialog now names those lines and offers the server's own way forward: invoices.post with
// deliverLocationId makes the delivery note of those lines and posts it with the invoice, in one transaction (0773:
// the stock leaves the chosen store; nothing is written if any check fails). The person picks the store (default
// first, with the store hint of a delivery note) and the PIN is asked as for any Confirmer. No rule is changed here.
import { invoicesPost } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { expectedOf } from '../../api/draft-revision';
import { ApiFailure } from '../../api/errors';
import { useApiClient } from '../../api/query';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { qtyInput } from '../../views/form/parse';
import { useToast } from '../../views/states/states';
import { ShortStockDetail } from '../inventaire/short-stock';
import { deliveryStoreHintText, useDeliveryStores } from '../inventaire/stock-by-store';
import { useUnitOptions } from './devis.form';
import type { Invoice } from './factures.form';

type Line = Invoice['lines'][number];

/**
 * The lines Confirmer cannot post without a delivery: an item, and neither an order line nor a delivery note line (0773).
 * 1604: a service is never delivered. Pure.
 */
export const undeliveredLines = (rec: { lines: readonly Line[] }): Line[] =>
  rec.lines.filter((l) => l.itemId !== null && !l.isService && l.salesOrderLineId === null && l.deliveryNoteLineId === null);

/** ErrorDialog.detail of delivery_required: the lines, by name and quantity. */
export function UndeliveredDetail({ rec }: { rec: Invoice }) {
  const { t } = useTranslation('ventes');
  const units = useUnitOptions();
  const lines = undeliveredLines(rec);
  if (lines.length === 0) return null;
  return (
    <ul className="o-dialog__text" data-testid="undelivered-lines">
      {lines.map((l) => (
        <li key={l.lineId}>{t('deliverPost.line', { item: l.description, qty: qtyInput(l.qty), unit: units.find((u) => u.value === l.unitId)?.label ?? '' })}</li>
      ))}
    </ul>
  );
}

type Problem = 'insufficient_stock' | 'already_decided' | 'draft_changed' | 'other';

/** "Créer la livraison et confirmer": the store the goods leave from, then invoices.post with it (PIN). */
export function DeliverAndPostDialog({ rec, onClose }: { rec: Invoice; onClose: () => void }) {
  const { t } = useTranslation('ventes');
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const lines = undeliveredLines(rec);
  const stores = useDeliveryStores(lines.map((l) => l.itemId!));
  const [store, setStore] = useState<string | null>(null);
  const chosen = store ?? stores.defaultId;
  const storeId = useId();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const sending = useRef(false);
  const hint = deliveryStoreHintText(stores.byLocation, chosen, lines.map((l) => ({ itemId: l.itemId!, qtyBase: Number(l.qtyBase ?? l.qty) })));

  async function post() {
    if (sending.current || !chosen) return;
    sending.current = true;
    setBusy(true);
    setProblem(null);
    try {
      await client.callOp(invoicesPost, { invoiceId: rec.id, deliverLocationId: chosen, ...expectedOf(rec) });
      await queryClient.invalidateQueries();
      toast.success(t('deliverPost.done'));
      onClose();
    } catch (e) {
      const code = e instanceof ApiFailure ? e.code : 'other';
      setProblem(code === 'insufficient_stock' || code === 'already_decided' || code === 'draft_changed' ? code : 'other');
      if (code === 'already_decided' || code === 'draft_changed') await queryClient.invalidateQueries();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={t('deliverPost.title')}
      onClose={onClose}
      centered
      buttons={[
        { label: t('deliverPost.confirm'), primary: true, disabled: busy || !chosen || lines.length === 0 || problem === 'already_decided' || problem === 'draft_changed', onClick: () => void post() },
        { label: t('deliverPost.cancel'), onClick: onClose },
      ]}
    >
      <p className="o-dialog__text">{t('deliverPost.body')}</p>
      <UndeliveredDetail rec={rec} />
      <div className="o-field">
        <label className="o-field__label" htmlFor={storeId}>
          {t('deliverPost.from')}
        </label>
        <div className="o-field__value">
          <select id={storeId} className="o-field__input" value={chosen ?? ''} disabled={busy || stores.loading} onChange={(e) => (setStore(e.target.value || null), setProblem(null))}>
            {chosen === null && <option value="">{t('deliverPost.pick')}</option>}
            {stores.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          {hint && <div className="o-field__hint">{hint}</div>}
        </div>
      </div>
      {busy && (
        <p className="o-dialog__text" role="status">
          {t('deliverPost.working')}
        </p>
      )}
      {problem && (
        <div role="alert">
          <p className="o-dialog__text">{problem === 'draft_changed' ? label('views:refusals.draft_changed') : t(`deliverPost.refusal.${problem}`)}</p>
          {problem === 'insufficient_stock' && chosen && (
            <ShortStockDetail rec={{ locationId: chosen, lines: lines.map((l) => ({ itemId: l.itemId!, description: l.description, unitId: l.baseUnitId ?? l.unitId ?? '', qty: l.qtyBase ?? l.qty })) }} />
          )}
        </div>
      )}
    </Dialog>
  );
}
