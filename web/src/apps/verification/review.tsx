// One check, read and decided (M-CH-02 … M-CH-06). checks.get gives the state, who asked / decided and, for a bill
// without a file, the bill AS IT IS NOW with contentChanged (the waiting row keeps what was asked: both are shown
// side by side). Worker identity: workers.identity_check (asked vs now, the face) and, BTP-010, the ID card photo
// through GET /v1/check-photos/<check>/id (0101/0401: text.check, only while THIS identity check waits, one Drive log
// line per opening; decision 16 "the Checker reads a worker's ID photo only through that worker's waiting identity
// check"); a decided check or a refused photo says so in words. Customer / supplier: the card as it is now
// (customers.get / suppliers.get: no snapshot read). First invoice: invoices.get and its customer's ICE.
// Marchés (W10b): the bid, the caution and the qualification certificate (tender.tsx), the revision asked vs now.
// MP1b: those three send expectedRev = the check's subjectRev; a 409 stale locks the buttons (reload).
// Self-approval is the server's: 403 forbidden_role said in plain French; the owner's own approval is flagged.
import { isolated } from '../../i18n/format';
import { billsGet, checksDecide, checksDecideCompanyLegal, customersGet, invoicesGet, suppliersGet, workersIdentityCheck, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { Shape } from '../../mosaid/Shape';
import { usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { formatDateValue, formatQty } from '../../views/list/widgets';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import { billLabel, useBillDuplicates } from '../comptabilite/bill-duplicate';
import { useOpenable } from '../links';
import { photoUrl } from '../ventes/produits.values';
import { StatusBadge } from './StatusBadge';
import { useMarchesSubject, type Amount } from './tender';
import { checksGetAny, decidable, decideRefusalOf, iceState, reasonError, personName, subjectOf, subjectPath, type CheckDetail, type DecideRefusal, type WaitingRow } from './logic';

type Identity = NonNullable<OpOutput<typeof workersIdentityCheck>>;
type Partner = NonNullable<OpOutput<typeof customersGet>> | NonNullable<OpOutput<typeof suppliersGet>>;
type Bill = NonNullable<CheckDetail['bill']>;
type AskedBill = NonNullable<WaitingRow['bill']>;

/** The decision write: one check, one decision (see logic.ts for the event rule). */
function useDecide(checkId: string, expectedRev: number | undefined, isCompanyLegal: boolean) {
  const { t } = useTranslation('verification');
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const sending = useRef(false);
  const last = useRef<{ approve: boolean; note: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<DecideRefusal | null>(null);

  async function run(approve: boolean, note: string | null): Promise<boolean> {
    if (sending.current) return false;
    sending.current = true;
    last.current = { approve, note };
    setBusy(true);
    setRefusal(null);
    try {
      const payload = expectedRev === undefined ? { checkId, approve, note } : { checkId, approve, note, expectedRev };
      // 0774 (Block B6): approving company_legal switches official invoicing on -> step-up PIN op only for that subject.
      await client.callOp(isCompanyLegal && approve ? checksDecideCompanyLegal : checksDecide, payload);
      toast.success(t(approve ? 'review.approved' : 'review.rejected'));
      await queryClient.invalidateQueries();
      return true;
    } catch (e) {
      const r = decideRefusalOf(e);
      setRefusal(r);
      if (r === 'already_decided' || r === 'not_found' || r === 'stale' || r === 'other') await queryClient.invalidateQueries();
      return false;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  // network: the SAME decision goes again (its outcome is unknown); never another choice
  const retry = () => last.current && void run(last.current.approve, last.current.note);
  return { busy, refusal, run, retry };
}

function RejectDialog({ busy, onConfirm, onClose }: { busy: boolean; onConfirm: (note: string) => void; onClose: () => void }) {
  const { t } = useTranslation('verification');
  const id = useId();
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const err = reasonError(note);
  return (
    <Dialog
      title={t('rejectDialog.title')}
      onClose={onClose}
      buttons={[
        {
          label: t('rejectDialog.confirm'),
          destructive: true,
          disabled: busy,
          onClick: () => {
            setTouched(true);
            if (!err) onConfirm(note.trim());
          },
        },
        { label: t('rejectDialog.cancel'), onClick: onClose },
      ]}
    >
      <div className="o-verif-dialog">
        <p className="o-dialog__text">{t('rejectDialog.body')}</p>
        <div className="o-field">
          <label className="o-field__label" htmlFor={id}>
            {t('rejectDialog.reason')}
          </label>
          <div className="o-field__value">
            <textarea id={id} required aria-describedby={touched && err ? id + '-error' : undefined} className="o-field__input o-verif-dialog__reason" rows={3} value={note} aria-invalid={(touched && err !== null) || undefined} onChange={(e) => setNote(e.target.value)} />
            {touched && err && (
              <div id={id + '-error'} className="o-field__error" role="alert">
                {t(`rejectDialog.${err}`)}
              </div>
            )}
          </div>
        </div>
      </div>
    </Dialog>
  );
}

/** « Approuver » decides for good: the name and the amount are read once more before it is sent. */
function ApproveDialog({ busy, kind, name, amount, onConfirm, onClose }: { busy: boolean; kind: string; name: string; amount: Amount | null; onConfirm: () => void; onClose: () => void }) {
  const { t } = useTranslation('verification');
  return (
    <Dialog
      title={t('approveDialog.title')}
      onClose={onClose}
      compact
      buttons={[
        { label: t('review.approve'), primary: true, disabled: busy, onClick: onConfirm },
        { label: t('rejectDialog.cancel'), onClick: onClose },
      ]}
    >
      <div className="o-verif-dialog">
        {name !== kind && <p className="o-dialog__text">{kind}</p>}
        <p className="o-verif-dialog__name">
          <bdi>{name}</bdi>
        </p>
        {amount && (
          <p className="o-verif-dialog__amount">
            <span>{amount.label}</span>
            <Money centimes={amount.centimes} />
          </p>
        )}
      </div>
    </Dialog>
  );
}

/** A phone, address or reference typed by a person keeps its own order inside an Arabic page. */
const own = (v: ReactNode) => (typeof v === 'string' || typeof v === 'number' ? <bdi>{v}</bdi> : v);

function Field({ label, children, changed }: { label: string; children: ReactNode; changed?: boolean }) {
  return (
    <div className="o-field" data-readonly="" data-changed={changed || undefined}>
      <span className="o-field__label">{label}</span>
      <div className="o-field__value">{own(children)}</div>
    </div>
  );
}

/** A value now, with what was asked under it when it differs. */
function Compared({ label, now, asked, render }: { label: string; now: string | number | null; asked?: string | number | null; render?: (v: string | number) => ReactNode }) {
  const { t } = useTranslation('verification');
  const show = (v: string | number | null) => (v === null || v === '' ? t('partner.empty') : render ? render(v) : v);
  const changed = asked !== undefined && asked !== now;
  const askedLabel = `${t('review.askedLabel')} `;
  return (
    <Field label={label} changed={changed}>
      <bdi>{show(now)}</bdi>
      {changed && (
        <div className="o-field__hint o-verif__asked">
          <Shape s="warn" />
          {askedLabel}
          <bdi>{show(asked)}</bdi>
        </div>
      )}
    </Field>
  );
}

const money = (v: string | number) => <Money centimes={Number(v)} />;
const date = (v: string | number) => <span dir="ltr">{formatDateValue(String(v))}</span>;

/** A line as asked (no HT: checks.waiting keeps its shape) or as it is now (checks.get / invoices.get send the HT). */
type ShownLine = AskedBill['lines'][number] & { htCentimes?: number | null };

/**
 * FW2 (MOS-UX-012): the line's HT as the server sends it (invoices.get htCentimes; checks.get / checks.waiting compute
 * a bill line's HT in SQL). Never computed here (no money arithmetic on the web): absent = an empty cell.
 */
export const lineHt = (l: ShownLine): number | null => l.htCentimes ?? null;

/**
 * The lines of a bill or an invoice. FW2 (MOS-UX-012): every money column says HT or TTC. `priceBasis` = what the
 * unit price is: a supplier bill's is its TTC line total divided by the quantity (checks.get / 0935), a sales
 * invoice's is HT, or TTC when the invoice is priced TTC (pricesIncludeVat).
 */
function BillLines({ lines, caption, priceBasis }: { lines: readonly ShownLine[]; caption: string; priceBasis: 'ht' | 'ttc' }) {
  const { t } = useTranslation('verification');
  return (
    <table className="o-list o-verif__lines">
      <caption className="o-verif__caption">{caption}</caption>
      <thead>
        <tr>
          <th className="o-list__head">{t('bill.description')}</th>
          <th className="o-list__head" data-num="">
            {t('bill.qty')}
          </th>
          <th className="o-list__head" data-num="">
            {t(priceBasis === 'ttc' ? 'bill.unitPriceTtc' : 'bill.unitPriceHt')}
          </th>
          <th className="o-list__head" data-num="">
            {t('bill.vatRate')}
          </th>
          <th className="o-list__head" data-num="">
            {t('bill.lineHt')}
          </th>
          <th className="o-list__head" data-num="">
            {t('bill.lineTtc')}
          </th>
        </tr>
      </thead>
      <tbody>
        {lines.map((l, i) => (
          <tr key={i} className="o-list__row">
            <td className="o-list__cell">{l.description ?? t('partner.empty')}</td>
            <td className="o-list__cell" data-num="" data-label={t('bill.qty')}>
              {l.qty === null ? '' : formatQty(l.qty)}
            </td>
            <td className="o-list__cell" data-num="" data-label={t(priceBasis === 'ttc' ? 'bill.unitPriceTtc' : 'bill.unitPriceHt')}>
              {l.unitPriceCentimes === null ? '' : <Money centimes={l.unitPriceCentimes} />}
            </td>
            <td className="o-list__cell" data-num="" data-label={t('bill.vatRate')}>
              {l.vatRateBp === null ? '' : isolated(`${formatQty(l.vatRateBp / 100).replace(/,00$/, '')} %`)}
            </td>
            <td className="o-list__cell" data-num="" data-label={t('bill.lineHt')}>
              {lineHt(l) === null ? '' : <Money centimes={lineHt(l)!} />}
            </td>
            <td className="o-list__cell" data-num="" data-label={t('bill.lineTtc')}>
              {l.lineTotalCentimes === null ? '' : <Money centimes={l.lineTotalCentimes} />}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const lineKey = (l: AskedBill['lines'][number]) => [l.description, l.qty, l.unitPriceCentimes, l.vatCentimes, l.vatRateBp, l.lineTotalCentimes].join('|');
/** The lines asked are the lines now (same order, same figures). */
export const sameLines = (asked: AskedBill['lines'], now: Bill['lines']) => asked.length === now.length && asked.every((l, i) => lineKey(l) === lineKey(now[i]!));

/**
 * FW2 (MOS-UX-012): the bill's document next to its figures. The file is served by GET /v1/files/<id> to who may read
 * the bill (purchases.view: files_select); a Checker without that right is told so in words (no empty frame). An image
 * is drawn; a PDF (no image) keeps its "Ouvrir la pièce" link, opened in a new tab.
 */
function BillDocument({ billId, fileAttached }: { billId: string; fileAttached: boolean }) {
  const { t } = useTranslation('verification');
  const canRead = usePermissions().has('purchases.view');
  const q = useOp(billsGet, { billId }, { enabled: canRead && fileAttached });
  const [notImage, setNotImage] = useState(false);
  if (!fileAttached) return null;
  let inner: ReactNode;
  if (!canRead) inner = <div className="o-verif__noimg">{t('bill.fileNoRight')}</div>;
  else if (q.isPending) inner = <div className="o-verif__noimg" role="status">{t('bill.fileLoading')}</div>;
  else if (q.isError) inner = <div className="o-verif__noimg" role="alert">{t('bill.fileFailed')}</div>;
  else {
    const url = photoUrl(q.data?.photoPath);
    inner = url ? (
      <>
        {!notImage && <img src={url} alt={t('bill.document')} className="o-verif__doc-img" data-testid="bill-document" onError={() => setNotImage(true)} />}
        <a className="o-btn o-btn--secondary" href={url} target="_blank" rel="noopener noreferrer">
          {t('bill.openFile')}
        </a>
      </>
    ) : (
      <div className="o-verif__noimg">{t('bill.fileMissing')}</div>
    );
  }
  return (
    <figure className="o-verif__doc" data-testid="bill-document-panel">
      <figcaption>{t('bill.document')}</figcaption>
      {inner}
    </figure>
  );
}

/**
 * FW2 (MOS-UX-012 / MOS-UX-016): a bill whose number is already posted for its supplier can never be confirmed, so an
 * approval would be wasted: the card says so, with the bill that carries the number (read with purchases.view only).
 */
function BillDuplicateWarning({ billId }: { billId: string }) {
  const { t } = useTranslation('verification');
  const canRead = usePermissions().has('purchases.view');
  const q = useOp(billsGet, { billId }, { enabled: canRead });
  const b = q.data;
  const found = useBillDuplicates({ id: b?.id ?? null, supplierId: b ? b.supplierId : null, supplierRef: b?.supplierRef ?? '', kind: b?.kind ?? 'invoice' });
  const first = found?.posted[0];
  if (!b || (!first && b.checkReason !== 'duplicate_document')) return null;
  return (
    <p className="o-form-banner o-verif__banner" role="alert" data-tone="danger" data-testid="verif-duplicate">
      <Shape s="danger" />
      {first ? t('bill.duplicateOf', { bill: billLabel(first) }) : t('bill.duplicate')}
    </p>
  );
}

function BillBody({ bill, asked, billId }: { bill: Bill; asked: AskedBill | null; billId: string }) {
  const { t } = useTranslation('verification');
  const a = asked ?? undefined;
  const reason = (value: string | number) => t(value === 'discount' ? 'bill.discountReason' : 'bill.returnReason');
  return (
    <>
      <BillDuplicateWarning billId={billId} />
      <div className="o-sheet__groups o-verif__bill-groups">
        <div className="o-sheet__group">
          <Compared label={t('bill.supplier')} now={bill.supplierName} asked={a?.supplierName} />
          <Compared label={t('bill.ref')} now={bill.supplierRef} asked={a?.supplierRef} />
          {bill.kind === 'credit_note' && <Compared label={t('bill.creditReason')}
            now={bill.creditNoteReason ?? null} asked={a?.creditNoteReason ?? bill.requestedCreditNoteReason ?? undefined} render={reason} />}
          <Compared label={t('bill.invoiceDate')} now={bill.invoiceDate} asked={a?.invoiceDate} render={date} />
          <Compared label={t('bill.dueDate')} now={bill.dueDate} render={date} />
        </div>
        <div className="o-sheet__group o-verif__amounts">
          <Compared label={t('bill.total')} now={bill.totalCentimes} asked={a?.totalCentimes} render={money} />
          <Compared label={t('bill.vat')} now={bill.vatCentimes} asked={a?.vatCentimes} render={money} />
          <Field label={t('bill.proposedBy')}><bdi>{personName(bill.proposedByName, t('deletedUser'))}</bdi></Field>
          <Field label={t('bill.file')}>
            <span className="o-verif__file" data-file={bill.fileAttached || undefined}>
              <Shape s={bill.fileAttached ? 'info' : 'warn'} />
              {t(bill.fileAttached ? 'bill.fileSince' : 'bill.sansPiece')}
            </span>
          </Field>
        </div>
        <BillDocument billId={billId} fileAttached={bill.fileAttached} />
      </div>
      <BillLines lines={bill.lines} caption={t('bill.lines')} priceBasis="ttc" />
      {asked && !sameLines(asked.lines, bill.lines) && <BillLines lines={asked.lines} caption={t('bill.askedLines')} priceBasis="ttc" />}
    </>
  );
}

function WorkerBody({ identity }: { identity: Identity }) {
  const { t } = useTranslation('verification');
  const [broken, setBroken] = useState(false);
  const [idBroken, setIdBroken] = useState(false);
  // the photo of the card asked about (the check's snapshot), opened by the server only while the check waits
  const idOpen = identity.status === 'waiting' && identity.asked.idDocumentId !== null;
  const face = photoUrl(identity.current.facePhotoPath);
  const rows: { key: 'name' | 'cin' | 'cnss'; asked: string | null; now: string | null }[] = [
    { key: 'name', asked: identity.asked.displayName, now: identity.current.displayName },
    { key: 'cin', asked: identity.asked.idNumber, now: identity.current.idNumber },
    { key: 'cnss', asked: identity.asked.cnssNumber, now: identity.current.cnssNumber },
  ];
  return (
    <>
      <p className="o-verif__privacy">{t('worker.privacy')}</p>
      <div className="o-verif__worker">
        <table className="o-list o-verif__identity">
          <thead>
            <tr>
              <th className="o-list__head" aria-hidden="true" />
              <th className="o-list__head">{t('review.asked')}</th>
              <th className="o-list__head">{t('review.current')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className="o-list__row" data-changed={r.asked !== r.now || undefined}>
                <th className="o-list__cell" scope="row">
                  {t(`worker.${r.key}`)}
                </th>
                <td className="o-list__cell">
                  <bdi>{r.asked ?? t('partner.empty')}</bdi>
                </td>
                <td className="o-list__cell">
                  <bdi>{r.now ?? t('partner.empty')}</bdi>
                  {r.asked !== r.now && (
                    <span className="o-verif__differs">
                      <Shape s="warn" />
                      {t('review.differs')}
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <figure className="o-verif__photo">
          {face && !broken ? <img src={face} alt={t('worker.face')} className="o-verif__img" onError={() => setBroken(true)} /> : <div className="o-verif__noimg">{t('worker.faceMissing')}</div>}
          <figcaption>{t('worker.face')}</figcaption>
        </figure>
        <figure className="o-verif__photo">
          {idOpen && !idBroken ? (
            <img src={`/v1/check-photos/${encodeURIComponent(identity.id)}/id`} alt={t('worker.idPhoto')} className="o-verif__img" data-testid="id-photo" onError={() => setIdBroken(true)} />
          ) : (
            <div className="o-verif__noimg" data-testid="id-photo">
              {t(idOpen ? 'worker.idPhotoFailed' : identity.current.idDocumentId || identity.asked.idDocumentId ? 'worker.idPhotoClosed' : 'worker.idPhotoNone')}
            </div>
          )}
          <figcaption>{t('worker.idPhoto')}</figcaption>
        </figure>
      </div>
    </>
  );
}

function PartnerFields({ p }: { p: Partner }) {
  const { t } = useTranslation('verification');
  const ice = iceState(p.ice);
  return (
    <div className="o-sheet__groups">
      <div className="o-sheet__group">
        <Compared label={t('partner.name')} now={p.name} />
        <Compared label={t('partner.legalName')} now={p.legalName} />
        <Field label={t('partner.ice')}>
          <span dir="ltr">{p.ice ?? t('partner.empty')}</span>
          <div className="o-field__hint o-verif__ice" data-state={ice} role={ice === 'ok' ? undefined : 'alert'}>
            <Shape s={ice === 'ok' ? 'ok' : 'warn'} />
            {t(ice === 'ok' ? 'partner.iceOk' : ice === 'bad' ? 'partner.iceBad' : 'partner.iceMissing')}
          </div>
        </Field>
        {/* 0197: RC (with its court city) and patente on the partner */}
        <Compared label={t('partner.rc')} now={p.tradeRegister === null ? null : [p.tradeRegister, p.tradeRegisterCity].filter(Boolean).join(' ')} />
        <Compared label={t('partner.taxId')} now={p.taxId} />
        <Compared label={t('partner.professionalTax')} now={p.professionalTax} />
      </div>
      <div className="o-sheet__group">
        <Compared label={t('partner.address')} now={p.address} />
        <Compared label={t('partner.city')} now={p.city} />
        <Compared label={t('partner.phone')} now={p.phone} />
      </div>
    </div>
  );
}

function Loaded<T>({ q, children }: { q: { isPending: boolean; isError: boolean; error: unknown; data: T | undefined; refetch: () => unknown }; children: (d: NonNullable<T>) => ReactNode }) {
  const { t } = useTranslation('verification');
  if (q.isPending) return <Loading rows={4} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data === null || q.data === undefined) return <Empty title={t('review.notFound')} />;
  return <>{children(q.data as NonNullable<T>)}</>;
}

function CustomerBody({ id }: { id: string }) {
  const { t } = useTranslation('verification');
  const q = useOp(customersGet, { customerId: id });
  return (
    <>
      <p className="o-verif__muted">{t('review.currentOnly')}</p>
      <Loaded q={q}>{(p) => <PartnerFields p={p} />}</Loaded>
    </>
  );
}

function SupplierBody({ id }: { id: string }) {
  const { t } = useTranslation('verification');
  const q = useOp(suppliersGet, { supplierId: id });
  return (
    <>
      <p className="o-verif__muted">{t('review.currentOnly')}</p>
      <Loaded q={q}>{(p) => <PartnerFields p={p} />}</Loaded>
    </>
  );
}

function InvoiceBody({ id }: { id: string }) {
  const { t } = useTranslation('verification');
  const q = useOp(invoicesGet, { invoiceId: id });
  return (
    <Loaded q={q}>
      {(inv) => (
        <>
          <p className="o-verif__muted">{t('invoice.body')}</p>
          <div className="o-sheet__groups">
            <div className="o-sheet__group">
              <Compared label={t('invoice.customer')} now={inv.customerName} />
              <Compared label={t('invoice.number')} now={inv.displayNumber ?? t('invoice.draft')} />
            </div>
            <div className="o-sheet__group">
              <Compared label={t('invoice.date')} now={inv.invoiceDate} render={date} />
              <Compared label={t('invoice.total')} now={inv.ttcCentimes} render={money} />
            </div>
          </div>
          <BillLines
            caption={t('bill.lines')}
            priceBasis={inv.pricesIncludeVat ? 'ttc' : 'ht'}
            lines={inv.lines.map((l) => ({ description: l.description, qty: l.qty, unitPriceCentimes: l.unitPriceCentimes, vatCentimes: l.vatCentimes, vatRateBp: l.vatRateBp, lineTotalCentimes: l.ttcCentimes, htCentimes: l.htCentimes }))}
          />
          {inv.lines.some((line) => line.vatExemptionArticle || line.vatOutOfScope) && (
            <ul aria-label={t('invoice.exemptionTitle')}>
              {inv.lines.filter((line) => line.vatExemptionArticle || line.vatOutOfScope).map((line) => (
                <li key={line.lineId}>{t(line.vatOutOfScope ? 'invoice.outOfScopeProof' : 'invoice.exemptionProof', {
                  position: line.position, article: line.vatExemptionArticle, reference: line.vatExemptionReference,
                })}</li>
              ))}
            </ul>
          )}
          <CustomerBody id={inv.customerId} />
        </>
      )}
    </Loaded>
  );
}

function Banner({ tone, children }: { tone: 'warning' | 'danger' | 'success'; children: ReactNode }) {
  return (
    <p className="o-form-banner o-verif__banner" role={tone === 'danger' ? 'alert' : 'status'} data-tone={tone}>
      <Shape s={tone === 'success' ? 'ok' : tone === 'warning' ? 'warn' : 'danger'} />
      {children}
    </p>
  );
}

type CompanyLegalDetail = NonNullable<NonNullable<CheckDetail['companyLegal']>>;

function CompanyLegalBody({ legal }: { legal: CompanyLegalDetail }) {
  const { t } = useTranslation('verification');
  const a = legal.asked;
  const c = legal.current;
  const ice = iceState(c.ice ?? a.ice);
  const rcNow = c.tradeRegister ? [c.tradeRegister, c.tradeRegisterCity].filter(Boolean).join(' · ') : null;
  const rcAsked = a.tradeRegister ? [a.tradeRegister, a.tradeRegisterCity].filter(Boolean).join(' · ') : null;
  return (
    <div className="o-verif__body">
      <div className="o-verif__grid">
        <div className="o-verif__col">
          <Compared label={t('partner.legalName')} now={c.legalName} asked={a.legalName} />
          <Compared label={t('company.legalForm')} now={c.legalForm} asked={a.legalForm} />
          <Compared label={t('company.capital')} now={c.capitalText} asked={a.capitalText} />
          <Field label={t('partner.ice')} changed={c.ice !== a.ice}>
            <span dir="ltr">{c.ice ?? t('partner.empty')}</span>
            <span className="o-verif__ice" data-state={ice}>
              <Shape s={ice === 'ok' ? 'ok' : ice === 'bad' ? 'danger' : 'warn'} />
              {t(ice === 'ok' ? 'partner.iceOk' : ice === 'bad' ? 'partner.iceBad' : 'partner.iceMissing')}
            </span>
            {c.ice !== a.ice && (
              <div className="o-field__hint o-verif__asked">
                <Shape s="warn" />
                {t('review.askedLabel')}
                <span dir="ltr">{a.ice ?? t('partner.empty')}</span>
              </div>
            )}
          </Field>
          <Compared label={t('partner.taxId')} now={c.taxId} asked={a.taxId} render={(v) => <span dir="ltr">{v}</span>} />
          <Compared label={t('partner.rc')} now={rcNow} asked={rcAsked} />
          <Compared label={t('partner.professionalTax')} now={c.professionalTax} asked={a.professionalTax} render={(v) => <span dir="ltr">{v}</span>} />
          <Compared label={t('worker.cnss')} now={c.cnssNumber} asked={a.cnssNumber} render={(v) => <span dir="ltr">{v}</span>} />
        </div>
        <div className="o-verif__col">
          <Compared label={t('partner.address')} now={c.address} asked={a.address} />
          <Compared label={t('partner.city')} now={c.city} asked={a.city} />
          <Compared label={t('partner.phone')} now={c.phone} asked={a.phone} render={(v) => <span dir="ltr">{v}</span>} />
          <Compared label={t('company.email')} now={c.email} asked={a.email} render={(v) => <span dir="ltr">{v}</span>} />
          <Compared label={t('company.bankName')} now={c.bankName} asked={a.bankName} />
          <Compared label={t('company.bankAccount')} now={c.bankAccount} asked={a.bankAccount} render={(v) => <span dir="ltr">{v}</span>} />
        </div>
      </div>
    </div>
  );
}

type NextKey = 'review.next.approvedInvoice' | 'review.next.approved' | 'review.next.rejected' | 'review.next.openInvoice' | 'review.openRecord';

/** After the decision: what to do now and the button back to the record (null while waiting, or replaced). */
export function nextStepOf(subject: string, status: string): { text: NextKey; open: NextKey } | null {
  const invoice = subject === 'invoice' || subject === 'supplier_invoice';
  const open: NextKey = invoice ? 'review.next.openInvoice' : 'review.openRecord';
  if (status === 'approved') return { text: invoice ? 'review.next.approvedInvoice' : 'review.next.approved', open };
  if (status === 'rejected') return { text: 'review.next.rejected', open };
  return null;
}

/** The review sheet of one check; `asked` = its waiting row (what was asked, for a bill) when still waiting. */
export function CheckReview({ checkId, asked }: { checkId: string; asked: WaitingRow | undefined }) {
  const { t } = useTranslation('verification');
  const q = useOp(checksGetAny, { checkId });
  const subject = q.data ? subjectOf(q.data.subjectType) : null;
  const iq = useOp(workersIdentityCheck, { checkId }, { enabled: subject === 'worker_identity' });
  const mp = useMarchesSubject(q.data);
  // Marchés & company_legal subjects: the revision this page shows goes with the decision (expectedRev -> stale)
  const decide = useDecide(checkId, (mp.active || subject === 'company_legal') && q.data ? q.data.subjectRev : undefined, subject === 'company_legal');
  const [rejecting, setRejecting] = useState(false);
  const [approving, setApproving] = useState(false);
  // the same read as InvoiceBody's (one cache entry): the amount the confirm step repeats
  const inv = useOp(invoicesGet, { invoiceId: q.data?.subjectId ?? '' }, { enabled: subject === 'invoice' });
  // L11: the record behind the check, only when this person may open it (the Checker holds no purchases.view)
  const open = useOpenable();
  const recordTo = q.data ? open(subjectPath(q.data.subjectType, q.data.subjectId)) : null;

  if (q.isPending) return <Loading rows={6} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Empty title={t('review.notFound')} />;
  const c = q.data;
  const s = subjectOf(c.subjectType);
  const kind = t(`subject.${s}`);
  // VER-01 / BTP-010: what the check is about (the waiting row's subjectLabel, e.g. a first invoice's customer)
  const title = asked?.partnerName ?? c.bill?.supplierName ?? c.companyLegal?.current.legalName ?? c.companyLegal?.asked.legalName ?? iq.data?.current.displayName ?? mp.title ?? asked?.subjectLabel ?? kind;
  const waiting = c.status === 'waiting';
  const changed =
    (c.bill?.contentChanged ?? false) ||
    (c.companyLegal?.contentChanged ?? false) ||
    (s === 'worker_identity' && (iq.data?.contentChanged ?? false)) ||
    mp.changed;
  // Live test 2026-12-14: once decided, the way back to the document is a clear button with the next step in words
  // (an approved invoice: go back and press Confirmer), not only the small « Ouvrir la fiche » link.
  const next = nextStepOf(s, c.status);
  // the worker's read must be there before deciding (the Checker approves what he saw)
  const readable =
    decidable(c.subjectType) &&
    (s !== 'worker_identity' || Boolean(iq.data)) &&
    (s !== 'supplier_invoice' || c.bill !== null) &&
    (s !== 'company_legal' || Boolean(c.companyLegal)) &&
    (!mp.active || mp.ready);
  // stale = locked until the page is reloaded (as money.tsx's invalid_event); network = only "Réessayer"
  const canDecide = waiting && readable && decide.refusal !== 'network' && decide.refusal !== 'stale';
  // C13: the server refused the person, not the choice: both buttons stay off, the banner says why
  const selfRefused = decide.refusal === 'self';

  const amount: Amount | null =
    s === 'supplier_invoice' && c.bill && c.bill.totalCentimes !== null ? { label: t('bill.total'), centimes: c.bill.totalCentimes }
    : s === 'invoice' && inv.data ? { label: t('invoice.total'), centimes: inv.data.ttcCentimes }
    : mp.amount;

  let body: ReactNode;
  if (s === 'unknown')
    body = (
      <div className="o-verif__unknown" role="status">
        <Shape s="warn" />
        <p className="o-state__help">{t('review.unknownBody')}</p>
      </div>
    );
  else if (s === 'company_legal')
    body = c.companyLegal ? <CompanyLegalBody legal={c.companyLegal} /> : <Banner tone="warning">{t('review.notReadable')}</Banner>;
  else if (s === 'supplier_invoice') body = c.bill ? <BillBody bill={c.bill} asked={waiting ? (asked?.bill ?? null) : null} billId={c.subjectId} /> : <Empty title={t('review.notFound')} />;
  else if (s === 'worker_identity') body = <Loaded q={iq}>{(d) => <WorkerBody identity={d} />}</Loaded>;
  else if (mp.active) body = mp.body;
  else if (s === 'customer') body = <CustomerBody id={c.subjectId} />;
  else if (s === 'supplier') body = <SupplierBody id={c.subjectId} />;
  else body = <InvoiceBody id={c.subjectId} />;

  return (
    <div className="o-form-bg">
      <div className="o-statusbar">
        <div className="o-statusbar__buttons">
          {canDecide && (
            <>
              <button type="button" className={decide.refusal === 'network' ? 'o-btn o-btn--secondary' : 'o-btn o-btn--primary'} disabled={decide.busy || changed || selfRefused || (s === 'invoice' && !inv.data)} onClick={() => setApproving(true)}>
                {t('review.approve')}
              </button>
              <button type="button" className="o-btn o-btn--secondary" disabled={decide.busy || selfRefused} onClick={() => setRejecting(true)}>
                {t('review.reject')}
              </button>
            </>
          )}
          {decide.refusal === 'network' && (
            <button type="button" className="o-btn o-btn--primary" disabled={decide.busy} onClick={decide.retry}>
              {t('review.retry')}
            </button>
          )}
        </div>
        <div className="o-verif__state">
          <StatusBadge status={c.status} />
        </div>
      </div>
      {decide.busy && (
        <p className="o-verif__muted" role="status">
          {t('review.working')}
        </p>
      )}
      {decide.refusal && <Banner tone="danger">{t(`refusal.${decide.refusal}`)}</Banner>}
      {waiting && changed && (
        <Banner tone="warning">
          {t(s === 'worker_identity' ? 'worker.changed' : s === 'company_legal' ? 'company.changed' : mp.active ? 'marches.changed' : 'bill.changed')} {t('review.changedApprove')}
        </Banner>
      )}
      {!waiting && c.selfApproved && <Banner tone="warning"><Trans ns="verification" i18nKey={s === 'supplier_invoice' && !(c.bill?.fileAttached ?? false) ? 'review.selfApprovedBill' : 'review.selfApproved'}
        values={{ name: personName(c.decidedByName, t('deletedUser')) }} components={{ person: <bdi /> }} /></Banner>}
      <div className="o-sheet o-verif__sheet" data-subject={s}>
        {/* VER-01: the kind above the title only when the title says something else (never the same words twice) */}
        {title !== kind && <div className="o-sheet__title-label">{kind}</div>}
        <h1 className="o-sheet__title">
          <bdi>{title}</bdi>
        </h1>
        <p className="o-verif__meta">
          <span><Trans ns="verification" i18nKey="review.requested" values={{ name: personName(c.requestedByName, t('deletedUser')), date: formatDateValue(c.requestedAt) }} components={{ person: <bdi />, when: <bdi dir="ltr" /> }} /></span>
          {c.decidedAt && <span><Trans ns="verification" i18nKey="review.decided" values={{ name: personName(c.decidedByName, t('deletedUser')), date: formatDateValue(c.decidedAt) }} components={{ person: <bdi />, when: <bdi dir="ltr" /> }} /></span>}
          {recordTo && !next && (
            <Link className="o-link" to={recordTo}>
              {t('review.openRecord')}
            </Link>
          )}
        </p>
        {next && recordTo && (
          <div className="o-verif__next" role="status">
            <p>{t(next.text)}</p>
            <Link className="o-btn o-btn--primary" to={recordTo}>
              {t(next.open)}
            </Link>
          </div>
        )}
        {body}
      </div>
      {approving && canDecide && !changed && (
        <ApproveDialog
          busy={decide.busy}
          kind={kind}
          name={title}
          amount={amount}
          onClose={() => setApproving(false)}
          onConfirm={() => {
            setApproving(false);
            void decide.run(true, null);
          }}
        />
      )}
      {rejecting && (
        <RejectDialog
          busy={decide.busy}
          onClose={() => setRejecting(false)}
          onConfirm={(note) =>
            void decide.run(false, note).then(() => {
              setRejecting(false);
            })
          }
        />
      )}
    </div>
  );
}
