// FW1 (UX audit 2026-12-01).
// MOS-UX-004: "Confirmer" on a draft invoice or credit note asks once first. The sheet says, in plain words, the
// number the document will get (invoices.next_number, 0946: the counter's next number now, the database's, never
// computed here), the customer, the totals (HT / TVA / TTC: the database's; with changes not saved yet, those of the lines on screen), that it can no longer be
// changed, and how a mistake is put right afterwards (an invoice by an "Avoir", a credit note by a new invoice).
// Enter confirms (the confirm button is the default one): one key more, no PIN added; the posting op, its PIN and its
// refusals are unchanged.
// N1 (flow gaps 2026-12-06): when official invoicing is not active, the sheet says so BEFORE the confirmation, in
// the place of the promised number (it would not be given: the invoice stays a draft). The owner gets the link to the
// switch here already.
// 2026-12-22: while no invoice has its number, an invoice's sheet warns when that number was already used by the
// earlier software (an imported invoice reaches it) and the owner can choose the first number from here (StartNumberCheck).
// MOS-UX-018: when Confirmer is refused because official invoicing is off (not_live), the owner gets a direct link
// to the switch (Comptabilité › Configuration › Paramètres), where MOS-UX-003's confirmation and PIN follow.
import { invoicesNextNumber, meCompany, type invoicesGet, type OpOutput } from '@erp/contract';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { StartNumberCheck } from '../invoice-start';
import { useOpenable } from '../links';
import { INVOICING_SWITCH_PATH } from './links';
import './factures.css';

type Invoice = NonNullable<OpOutput<typeof invoicesGet>>;

/** FormAction.confirm.detail of Confirmer on a draft invoice / credit note. */
export function PostConfirmDetail({ rec, dirty, totals = null }: { rec: Invoice; dirty: boolean; totals?: Pick<Invoice, 'htCentimes' | 'vatCentimes' | 'ttcCentimes'> | null }) {
  const { t } = useTranslation('ventes');
  const credit = rec.kind === 'credit_note';
  const company = useOp(meCompany, {});
  // N1: only a company known NOT to be live is told so; while it loads (or if it cannot be read) the sheet is as before
  const notLive = company.data?.invoicingLive === false;
  const n = useOp(invoicesNextNumber, { invoiceId: rec.id }, { enabled: !notLive });
  const open = useOpenable();
  const switchTo = notLive && company.data?.isOwner ? open(INVOICING_SWITCH_PATH) : null;
  const p = (key: string) => `${credit ? 'creditPostConfirm' : 'postConfirm'}.${key}` as 'postConfirm.locked';
  const shown = (dirty && totals) || rec;
  const number = n.isPending ? t('postConfirm.numberLoading') : (n.data?.displayNumber ?? null);
  return (
    <div className="o-post-confirm" data-testid="post-confirm">
      {notLive && (
        <div className="o-post-confirm__notlive" role="alert" data-testid="post-confirm-not-live">
          <strong>{t('postConfirm.notLiveTitle')}</strong>
          <p className="o-dialog__text">{t('postConfirm.notLiveBody')}</p>
          {switchTo && (
            <Link className="o-btn o-btn--secondary" to={switchTo}>
              {t('notLiveLink.open')}
            </Link>
          )}
        </div>
      )}
      {!credit && !notLive && n.data?.displayNumber && <StartNumberCheck invoiceDate={rec.invoiceDate} printed={n.data.displayNumber} />}
      <dl className="o-post-confirm__facts">
        {!notLive && (
          <div className="o-post-confirm__row" data-big>
            <dt>{t(p('number'))}</dt>
            <dd>{number !== null ? <bdi dir="ltr">{number}</bdi> : t('postConfirm.numberUnknown')}</dd>
          </div>
        )}
        <div className="o-post-confirm__row">
          <dt>{t('postConfirm.customer')}</dt>
          <dd>{rec.customerName}</dd>
        </div>
        <div className="o-post-confirm__row">
          <dt>{t('postConfirm.ht')}</dt>
          <dd>
            <Money centimes={shown.htCentimes} />
          </dd>
        </div>
        <div className="o-post-confirm__row">
          <dt>{t('postConfirm.vat')}</dt>
          <dd>
            <Money centimes={shown.vatCentimes} />
          </dd>
        </div>
        <div className="o-post-confirm__row" data-big>
          <dt>{t('postConfirm.ttc')}</dt>
          <dd>
            <Money centimes={shown.ttcCentimes} />
          </dd>
        </div>
      </dl>
      {!notLive && number !== null && !n.isPending && <p className="o-dialog__text o-post-confirm__note">{t('postConfirm.numberNote')}</p>}
      <ul className="o-post-confirm__consequences">
        <li>{t(p('locked'))}</li>
        <li>{t(p('correct'))}</li>
      </ul>
      {dirty && <p className="o-dialog__text o-post-confirm__note">{t(totals ? 'postConfirm.dirty' : 'postConfirm.dirtySaved')}</p>}
    </div>
  );
}

/** Next to the disabled Confirmer of a company not live yet: what to do about it (the banner above says why). */
export function NotLiveWhy({ id }: { id: string }) {
  const { t } = useTranslation('ventes');
  const company = useOp(meCompany, {});
  const open = useOpenable();
  const to = company.data?.isOwner ? open(INVOICING_SWITCH_PATH) : null;
  return (
    <p className="o-post-blocked" id={id}>
      {to ? <Link to={to}>{t('notLiveLink.open')}</Link> : t('notLiveLink.askOwner')}
    </p>
  );
}

/** ErrorDialog.detail of not_live: the owner goes straight to the switch. */
export function NotLiveDetail({ onClose }: { rec: Invoice; error?: unknown; onClose?: () => void }) {
  const { t } = useTranslation('ventes');
  const company = useOp(meCompany, {});
  const open = useOpenable();
  const to = open(INVOICING_SWITCH_PATH);
  // the dialog's body already says the owner switches it on; only the owner gets the way there
  if (!company.data?.isOwner || !to) return null;
  return (
    <p className="o-dialog__text">
      <Link className="o-btn o-btn--secondary" to={to} onClick={() => onClose?.()}>
        {t('notLiveLink.open')}
      </Link>
    </p>
  );
}
