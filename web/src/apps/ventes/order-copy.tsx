import { meCompany, quotesCreate, type OpInput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { ApiFailure } from '../../api/errors';
import { refreshAfterWrite, useApiClient, useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { ErrorState, Loading } from '../../views/states/states';
import type { Order } from './commandes.form';
import type { Quote } from './devis.form';
import { QUOTE_PATH, recordPath } from './links';

/** Copy line units, not base quantities. Recheck any discount under the current writer's limits. */
export function draftFromSale(source: Order | Quote, pricesIncludeVat: boolean, clientEventId: string): OpInput<typeof quotesCreate> | null {
  if (source.pricesIncludeVat !== pricesIncludeVat) return null;
  return {
    clientEventId, customerId: source.customerId, projectId: null, validUntil: null, expectedPricesIncludeVat: pricesIncludeVat,
    lines: source.lines.map((line) => ({
      ...(line.itemId ? { itemId: line.itemId } : {}),
      ...(line.unitId ? { unitId: line.unitId } : {}),
      description: line.description, qty: Number(line.qty), vatRateBp: line.vatRateBp,
      priceSource: 'manual', unitPriceCentimes: line.unitPriceCentimes,
      listPriceCentimes: line.listPriceCentimes ?? null, discountBp: line.discountBp ?? null,
    })),
  };
}

export function CopyToQuoteDialog({ rec, onClose }: { rec: Order | Quote; onClose: () => void }) {
  const { t } = useTranslation('views');
  const label = useLabel();
  const company = useOp(meCompany, {});
  const client = useApiClient();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [event] = useState(() => crypto.randomUUID());
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [basisChanged, setBasisChanged] = useState(false);
  const quote = 'quoteDate' in rec;
  const input = !basisChanged && company.data && draftFromSale(rec, company.data.pricesIncludeVat, event);

  async function create() {
    if (!input || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const { id } = await client.callOp(quotesCreate, input);
      await refreshAfterWrite(qc, 'document');
      onClose();
      void navigate(recordPath(QUOTE_PATH, id));
    } catch (e) {
      if (e instanceof ApiFailure && e.code === 'price_basis_changed') {
        setBasisChanged(true);
        void company.refetch();
      } else setError(e);
    } finally {
      setBusy(false);
      inFlight.current = false;
    }
  }

  return (
    <Dialog title={t('actionsMenu.duplicate')} onClose={() => { if (!inFlight.current) onClose(); }} buttons={[
      ...(input ? [{ label: quote ? t('actionsMenu.newQuote') : label('ventes:commandeForm.actions.toQuote'), onClick: () => void create(), primary: true, disabled: busy }] : []),
      { label: t('dialog.cancel'), disabled: busy, onClick: onClose },
    ]}>
      {company.isPending ? <Loading rows={2} /> : company.error ? <ErrorState error={company.error} onRetry={company.refetch} />
        : input ? <>
          <p>{quote ? t('actionsMenu.quoteCopy', { customer: rec.customerName })
            : t('actionsMenu.orderCopy', { customer: rec.customerName, number: rec.displayNumber })}</p>
          <p>{label('ventes:factureForm.totals.ttc')} <Money centimes={rec.ttcCentimes} /></p>
        </> : <>
          <p>{quote ? t('actionsMenu.quotePriceChange') : t('actionsMenu.orderPriceChange')}</p>
          <Link to={recordPath(QUOTE_PATH, 'new')}>{t('actionsMenu.newQuote')}</Link>
        </>}
      {error != null && <ErrorState error={error} />}
    </Dialog>
  );
}
