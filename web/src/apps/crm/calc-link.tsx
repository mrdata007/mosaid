// CRM ↔ Calculateur de devis (architecture 2026-12-05 v2, 9.2 « CRM » row, phase 2d), on the opportunity form, for people
// with calc.use (the card's own CRM rights decide the rest):
//   « Calculer »   a new calculation for the card: the calculator's model tiles open and the card's id travels in the
//                  navigation state (never in the URL); the SERVER reads the customer and the title from the card
//                  (opportunities.create_calc), so nothing typed here can differ from the card.
//   « Calculs »    the card's calculations (every version), each with its status — computed from its quote, never typed
//                  twice — the quote's number (sales.view) and the price (calc.price only; the quote's HT).
// Won / lost stays the CRM's own action: nothing here moves the card.
import { opportunitiesCalcs } from '@erp/contract';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { ck, quotePath } from './logic';

const CALC_PATH = '/a/calculateur/calculs';

/** What a card gives the dialog (an opportunities.get answer fits). */
interface CardLike {
  id: string;
  name: string;
  customerId: string | null;
  customerName: string | null;
}

/** « Calculer »: opens the calculator's model tiles for this card. */
export function CalcStartDialog({ rec, onClose }: { rec: CardLike; onClose: () => void }) {
  const label = useLabel();
  const navigate = useNavigate();
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    onClose();
    void navigate(CALC_PATH, { state: { calcNew: { customerId: rec.customerId, customerName: rec.customerName, title: rec.name, origin: 'crm', opportunityId: rec.id } } });
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <Dialog title={label(ck('actions.calc'))} onClose={onClose} buttons={[{ label: label('views:dialog.cancel'), onClick: onClose }]}>
      <p className="o-crm-muted">{label(ck('calc.redirect'))}</p>
    </Dialog>
  );
}

/** The « Calculs » tab: every calculation of the card, newest first. */
export function CalcPanel({ rec }: { rec: { id: string } }) {
  const { t } = useTranslation('crm');
  const calcs = useOp(opportunitiesCalcs, { opportunityId: rec.id });
  if (calcs.isPending) return <p className="o-crm-muted">{t('calc.loading')}</p>;
  if (calcs.isError) return <p className="o-crm-muted" role="alert">{t('calc.error')}</p>;
  if (calcs.data.length === 0) return <p className="o-crm-muted">{t('calc.none')}</p>;
  return (
    <ul className="o-crm-quotes" data-crm-calcs="">
      {calcs.data.map((c) => (
        <li key={c.id} className="o-crm-quotes__row" data-calc={c.id}>
          <Link to={`${CALC_PATH}?id=${encodeURIComponent(c.id)}`}>{c.title}</Link>
          {c.version > 1 && <span className="o-crm-chip">{t('calc.version', { n: c.version })}</span>}
          <span className="o-crm-chip" data-status={c.status}>
            {t(`calc.status.${c.status}`)}
          </span>
          {c.quoteId !== null && <Link to={quotePath(c.quoteId)}>{c.quoteNumber ?? t('quote.draft')}</Link>}
          {c.priceCentimes !== null && <Money centimes={c.priceCentimes} />}
        </li>
      ))}
    </ul>
  );
}
