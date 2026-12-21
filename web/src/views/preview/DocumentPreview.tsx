// Aperçu (V9, journey J12): the document as the customer would see it, INSIDE the app only — there is no
// customer portal and no public link (a real portal = a token table and a public route: its own plan, REVIEW
// STOP). Every figure is the record's (the database's). The official document is the server's PDF:
// Télécharger / Imprimer make it on click (never on page load). A draft carries the server's draft mark and
// no number, as its PDF does. J12 was never captured: this page is Mosaid's own layout (no gate 1 / 2).
// The views catalogue first (i18n/index.ts): this engine's chunk loads it.
import '../../i18n/ns/views';
import { CANCELLED_MARK, companyPreviewLegal, DRAFT_MARK, meCompany } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { useOp } from '../../api/query';
import { useSession } from '../../auth/session';
import { Money } from '../../i18n/Money';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, type ViewProps } from '../../shell/context';
import { ControlPanel } from '../ControlPanel';
import { dateText, qtyInput } from '../form/parse';
import type { FormDef } from '../form/types';
import { DownloadIcon, PrintIcon } from '../icons';
import { showStubs } from '../replica';
import { Empty, ErrorState, Loading } from '../states/states';
import { downloadPdf, openPdf, pdfFileName } from './pdf';
import './preview.css';

// oxlint-disable-next-line typescript/no-explicit-any -- the record type is checked in the form's definition
type AnyForm = FormDef<any, any, any>;

export function DocumentPreview({ action, recordId }: ViewProps) {
  const form = action.form;
  if (!form?.preview || !recordId) return null;
  return <PreviewScreen form={form} recordId={recordId} />;
}

function PreviewScreen({ form, recordId }: { form: AnyForm; recordId: string }) {
  const { t } = useTranslation('views');
  const a = useAction();
  const label = useLabel();
  const q = form.useRecord(recordId);
  const listPath = `/a/${a.app.id}/${a.actionId}`;
  const crumbs = [
    { label: a.crumbs[0]?.label ?? '', to: listPath },
    { label: String((q.data ? form.title(q.data) : null) ?? recordId), to: `${listPath}/${encodeURIComponent(recordId)}` },
    { label: t('preview.crumb') },
  ];
  const unavailable = q.data && form.preview?.unavailable?.(q.data);
  let body;
  if (q.isPending) body = <Loading rows={6} />;
  else if (q.error) body = <ErrorState error={q.error} onRetry={q.refetch} />;
  else if (!q.data) body = <Empty />;
  else if (unavailable) body = <p className="o-form-banner" role="status">{label(unavailable)}</p>;
  else body = <PreviewBody form={form} rec={q.data} formPath={`${listPath}/${encodeURIComponent(recordId)}`} />;
  return (
    <div className="o-form-view o-preview-view">
      <ControlPanel start={<Breadcrumbs crumbs={crumbs} heading={q.isPending || Boolean(q.error) || !q.data || Boolean(unavailable)} />} />
      <div className="o-content">{body}</div>
    </div>
  );
}

function PreviewBody({ form, rec, formPath }: { form: AnyForm; rec: unknown; formPath: string }) {
  const { t } = useTranslation('views');
  const label = useLabel();
  const session = useSession();
  const location = useLocation();
  const def = form.preview!;
  const company = useOp(meCompany, {});
  const partnerId = def.partnerId?.(rec) ?? null;
  const invoiceId = def.invoiceId?.(rec) ?? null;
  const kind = def.pdf === 'purchase_order' ? 'purchase' : 'sale';
  const legal = useOp(
    companyPreviewLegal,
    { kind, partnerId, invoiceId },
    { enabled: partnerId !== null || invoiceId !== null, retry: false },
  );
  const seller = legal.data?.seller ?? null;
  const partner = legal.data?.partner ?? null;
  const sellerName = seller?.legalName || legal.data?.companyName || company.data?.name || '';
  const partnerName = partner?.legalName || partner?.name || def.customer(rec);
  const inclusive = def.pricesIncludeVat?.(rec) ?? company.data?.pricesIncludeVat;
  const priceBasis = inclusive === undefined ? null : inclusive ? 'TTC' : 'HT';
  const sellerIds = [
    seller?.ice ? `ICE ${seller.ice}` : null,
    seller?.if ? `IF ${seller.if}` : null,
    seller?.rc ? `RC ${[seller.rc, seller.tradeRegisterCity].filter(Boolean).join(' ')}` : null,
    seller?.patente ? `Patente ${seller.patente}` : null,
    seller?.cnss ? `CNSS ${seller.cnss}` : null,
  ].filter(Boolean) as string[];
  const partnerIds = [
    partner?.ice ? `ICE ${partner.ice}` : null,
    partner?.if ? `IF ${partner.if}` : null,
    partner?.rc ? `RC ${partner.rc}` : null,
    partner?.patente ? `Patente ${partner.patente}` : null,
  ].filter(Boolean) as string[];
  const [failure, setFailure] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const doc = label(typeof def.docKey === 'function' ? def.docKey(rec) : def.docKey);
  const number = def.number(rec);
  const mark = def.mark(rec);
  const totals = form.totals?.(rec) ?? [];
  const ttc = totals.find((x) => x.big)?.centimes ?? null;
  const id = form.recordId(rec);

  async function act(fn: () => Promise<void>) {
    setFailure(null);
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setFailure(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="o-preview-bg">
      <p className="o-form-banner o-preview__banner" role="status" data-tone="info">
        {t('preview.banner')}
        <Link className="o-preview__back" to={formPath} state={location.state}>
          {t('preview.back')}
        </Link>
      </p>
      {failure !== null && <ErrorState error={failure} />}
      <div className="o-portal">
        <aside className="o-portal__side" aria-label={t('preview.side')}>
          {ttc !== null && (
            <p className="o-portal__amount" data-testid="preview-amount">
              <Money centimes={ttc} />
            </p>
          )}
          {showStubs() && def.awaitsAnswer(rec) && (
            <>
              <button type="button" className="o-btn o-btn--primary o-portal__wide" aria-disabled="true">
                {t('preview.accept')}
              </button>
              <button type="button" className="o-btn o-btn--secondary o-portal__wide" aria-disabled="true">
                {t('preview.refuse')}
              </button>
            </>
          )}
          <div className="o-portal__tools">
            <button
              type="button"
              className="o-btn o-btn--secondary"
              disabled={busy}
              onClick={() => void act(() => downloadPdf(session.transport, def.pdf, id, pdfFileName(doc, number, t('preview.draftWord'))))}
            >
              <DownloadIcon className="o-portal__icon" />
              {t('preview.download')}
            </button>
            {/* the tab opens inside the click (openPdf), before the network wait */}
            <button type="button" className="o-btn o-btn--secondary" disabled={busy} onClick={() => void act(() => openPdf(session.transport, def.pdf, id))}>
              <PrintIcon className="o-portal__icon" />
              {t('preview.print')}
            </button>
          </div>
          {showStubs() && (
            <div className="o-portal__contact" aria-disabled="true">
              <span className="o-portal__contact-title">{t('preview.contact')}</span>
            </div>
          )}
        </aside>
        <article className="o-portal__doc" aria-label={t('preview.document')}>
          {mark && (
            <p className="o-portal__mark" role="note" data-mark={mark}>
              {mark === 'draft' ? DRAFT_MARK : CANCELLED_MARK}
            </p>
          )}
          <p className="o-portal__company">{sellerName}</p>
          {seller && (
            <div className="o-portal__legal" data-testid="preview-seller-legal">
              {(seller.legalForm || seller.capital) && (
                <p>{[seller.legalForm, seller.capital].filter(Boolean).join(' · ')}</p>
              )}
              {(seller.address || seller.city) && (
                <p>{[seller.address, seller.city].filter(Boolean).join(', ')}</p>
              )}
              {sellerIds.length > 0 && <p><bdi>{sellerIds.join(' · ')}</bdi></p>}
              {(seller.phone || seller.email) && (
                <p><bdi>{[seller.phone, seller.email].filter(Boolean).join(' · ')}</bdi></p>
              )}
            </div>
          )}
          <h1 className="o-portal__title">{number ? <>{doc} <bdi className="o-portal__number">{number}</bdi></> : doc}</h1>
          <dl className="o-portal__info">
            <div>
              <dt>{def.partyKey ? label(def.partyKey) : t('preview.customer')}</dt>
              <dd>
                <div>{partnerName}</div>
                {partner && (
                  <div className="o-portal__partner-legal" data-testid="preview-partner-legal">
                    {(partner.address || partner.city) && (
                      <div>{[partner.address, partner.city].filter(Boolean).join(', ')}</div>
                    )}
                    {partnerIds.length > 0 && <div><bdi>{partnerIds.join(' · ')}</bdi></div>}
                    {partner.phone && <div><bdi>{partner.phone}</bdi></div>}
                  </div>
                )}
              </dd>
            </div>
            {def.dates(rec).map((d) => (
              <div key={d.labelKey}>
                <dt>{label(d.labelKey)}</dt>
                <dd>{d.date ? dateText(d.date) : '—'}</dd>
              </div>
            ))}
          </dl>
          {(() => {
            const lines = def.lines(rec);
            const hasDiscount = lines.some((l) => (l.discountBp ?? 0) > 0 && l.listPriceCentimes !== null && l.listPriceCentimes !== undefined);
            return (
              <div className="mo-tfit" data-sticky-first="" tabIndex={0} role="region" aria-label={t('form.linesRegion')}>
                {/* phone: one card per line (table-fit.css), so no amount sits off screen; roles keep the table for screen readers */}
                <table className="o-portal__lines mo-tstack" role="table">
                  <thead role="rowgroup">
                    <tr role="row">
                      <th role="columnheader" scope="col">{t('preview.line.description')}</th>
                      <th role="columnheader" scope="col" className="o-portal__num">
                        {t('preview.line.qty')}
                      </th>
                      <th role="columnheader" scope="col" className="o-portal__num">
                        {priceBasis ? `${t('preview.line.price')} ${priceBasis}` : t('preview.line.price')}
                      </th>
                      {hasDiscount && (
                        <th role="columnheader" scope="col" className="o-portal__num">
                          {t('preview.line.discount')}
                        </th>
                      )}
                      <th role="columnheader" scope="col" className="o-portal__num">
                        {t('preview.line.vat')}
                      </th>
                      <th role="columnheader" scope="col" className="o-portal__num">
                        {t('preview.line.ht')}
                      </th>
                    </tr>
                  </thead>
                  <tbody role="rowgroup">
                    {lines.map((l) => {
                      const discounted = (l.discountBp ?? 0) > 0 && l.listPriceCentimes !== null && l.listPriceCentimes !== undefined;
                      const shownPrice = discounted ? l.listPriceCentimes! : l.unitPriceCentimes;
                      return (
                        <tr role="row" key={l.key}>
                          <td role="cell">{l.description}</td>
                          <td role="cell" className="o-portal__num" data-label={t('preview.line.qty')}>{qtyInput(l.qty)}</td>
                          <td role="cell" className="o-portal__num" data-label={priceBasis ? `${t('preview.line.price')} ${priceBasis}` : t('preview.line.price')}>{shownPrice === null ? null : <Money centimes={shownPrice} />}</td>
                          {hasDiscount && (
                            <td role="cell" className="o-portal__num" data-label={t('preview.line.discount')}>
                              {discounted ? t('preview.discountRate', { rate: qtyInput(String(l.discountBp! / 100)) }) : '—'}
                            </td>
                          )}
                          <td role="cell" className="o-portal__num" data-label={t('preview.line.vat')}>{l.vatRateBp === null ? null : t('preview.vatRate', { rate: qtyInput(String(l.vatRateBp / 100)) })}</td>
                          <td role="cell" className="o-portal__num" data-label={t('preview.line.ht')}>
                            <Money centimes={l.htCentimes} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            );
          })()}
          <dl className="o-portal__totals" data-testid="preview-totals">
            {totals.map((x, i) => (
              <div key={`${x.labelKey}-${i}`} data-big={x.big || undefined}>
                <dt>{x.text ?? label(x.labelKey)}</dt>
                <dd>
                  <Money centimes={x.centimes} />
                </dd>
              </div>
            ))}
          </dl>
        </article>
      </div>
    </div>
  );
}
