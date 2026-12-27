// Boîte de réception › one item (?item=<id>, inbox.get): the status bar Reçu › Lu › À vérifier › Brouillon › Terminé
// with the buttons this person may use in this state (logic.ts itemActions: the database's rules of 0115), the reason
// it waits in French, then the paper on the left (each page from GET /v1/files/:id: image, or the PDF in a frame;
// page switcher) and the read fields on the right (orange outline on a field read with low confidence; the lines).
// A sender's own item (full = false) shows its pages, status and note only: the read fields are null.
// Writes: Créer le brouillon (inbox.create_draft, optional supplier from suppliers.list), Reclasser, Relire, Rejeter
// (confirm). The draft itself is confirmed in Achats with its own rules (PIN); nothing is posted here.
import { inboxAcceptExternal, inboxBin, inboxConfirmNotHr, inboxCreateDraft, inboxGet, inboxReclassify, inboxReject, inboxReleaseFromRh, inboxRetry, InboxSettableClass, LIST_MAX, suppliersList } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { apiBase } from '../../api/transport';
import { Money } from '../../i18n/Money';
import { Shape } from '../../mosaid/Shape';
import { Breadcrumbs, type Crumb } from '../../shell/ActionPage';
import { usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { Dialog } from '../../views/dialog/Dialog';
import { CloseIcon, TrashIcon } from '../../views/icons';
import { ChevronIcon } from '../../views/icons-shell';
import { formatQty } from '../../views/list/widgets';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import { BinEvent } from './events';
import { canAcceptExternal, canBin, canConfirmNotHr, canReleaseFromRh, dayText, inboxCode, itemActions, linkedPath, localText, reasonKey, stepOf, STEPS, type InboxCode, type Item } from './logic';
import { ClassLabel, StatusBadge } from './ui';
import { ItemReaderStatus } from './reader-status';

const SETTABLE = InboxSettableClass.options;

function fileUrl(fileId: string): string {
  return `${apiBase()}/v1/files/${encodeURIComponent(fileId)}`;
}

/** One write of the form: one request at a time, the refusal in French, the page re-read after. */
function useWrite() {
  const { t } = useTranslation('inbox');
  const queryClient = useQueryClient();
  const toast = useToast();
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<InboxCode | null>(null);
  async function run<T>(
    write: () => Promise<T>,
    doneKey: 'draftDone' | 'reclassified' | 'retried' | 'rejected' | 'acceptedExternal' | 'refusedExternal' | 'confirmedNotHr' | 'releasedFromRh',
  ): Promise<T | null> {
    if (sending.current) return null;
    sending.current = true;
    setBusy(true);
    setRefusal(null);
    try {
      const out = await write();
      toast.success(t(`actions.${doneKey}`));
      await queryClient.invalidateQueries();
      return out;
    } catch (e) {
      const code = inboxCode(e);
      setRefusal(code);
      // the item moved meanwhile (read, decided by someone else): show it as it now is
      if (code === 'already_decided' || code === 'not_ready' || code === 'not_found' || code === 'other') await queryClient.invalidateQueries();
      return null;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return { busy, refusal, run, clear: () => setRefusal(null) };
}

function Steps({ status }: { status: Item['status'] }) {
  const { t } = useTranslation('inbox');
  const current = stepOf(status);
  return (
    <ol className="o-statusbar__steps" aria-label={STEPS.map((s) => t(`steps.${s}`)).join(' / ')}>
      {STEPS.map((s) => (
        <li key={s} className="o-statusbar__step" aria-current={s === current ? 'step' : undefined}>
          {t(`steps.${s}`)}
        </li>
      ))}
    </ol>
  );
}

function Pages({ item }: { item: Item }) {
  const { t } = useTranslation('inbox');
  const [n, setN] = useState(1);
  const [broken, setBroken] = useState<Record<string, boolean>>({});
  const [confirmExtPdf, setConfirmExtPdf] = useState(false);
  const total = item.files.length;
  if (total === 0) return <Empty title={t('item.noPages')} />;
  const page = item.files[Math.min(n, total) - 1]!;
  const url = fileUrl(page.fileId);
  const isExternalPdf = item.external && page.mime === 'application/pdf';
  return (
    <section className="o-inbox-item__paper" aria-label={t('item.pages')}>
      <div className="o-inbox-item__pager">
        <button type="button" className="o-btn o-btn--secondary" aria-label={t('item.prev')} disabled={n <= 1} onClick={() => setN(n - 1)}>
          <ChevronIcon className="o-inbox__prev" />
        </button>
        <span className="o-inbox-item__page-no" role="status">
          {t('item.page', { n, total })}
        </span>
        <button type="button" className="o-btn o-btn--secondary" aria-label={t('item.next')} disabled={n >= total} onClick={() => setN(n + 1)}>
          <ChevronIcon />
        </button>
        {isExternalPdf ? (
          <button type="button" className="o-btn o-btn--link" onClick={() => setConfirmExtPdf(true)}>
            {t('item.openFile')}
          </button>
        ) : (
          <a className="o-btn o-btn--link" href={url} target="_blank" rel="noopener noreferrer">
            {t('item.openFile')}
          </a>
        )}
      </div>
      <div className="o-inbox-item__view" data-mime={page.mime}>
        {page.mime === 'application/pdf' ? (
          <iframe key={page.fileId} className="o-inbox-item__pdf" src={url} sandbox="" title={t('item.pdfTitle', { n })} />
        ) : broken[page.fileId] ? (
          <p className="o-inbox__muted">{t('item.noPreview')}</p>
        ) : (
          <img key={page.fileId} className="o-inbox-item__img" src={url} alt={t('item.imageAlt', { n })} onError={() => setBroken((b) => ({ ...b, [page.fileId]: true }))} />
        )}
      </div>
      {confirmExtPdf && (
        <Dialog
          title={t('external.downloadConfirmTitle')}
          onClose={() => setConfirmExtPdf(false)}
          buttons={[
            {
              label: t('external.downloadConfirmOk'),
              primary: true,
              onClick: () => {
                setConfirmExtPdf(false);
                window.open(url, '_blank', 'noopener,noreferrer');
              },
            },
            { label: t('external.downloadConfirmCancel'), onClick: () => setConfirmExtPdf(false) },
          ]}
        >
          <p className="o-dialog__text">{t('external.downloadConfirmBody')}</p>
        </Dialog>
      )}
    </section>
  );
}

function Field({ label, children, low }: { label: string; children: ReactNode; low?: boolean }) {
  const { t } = useTranslation('inbox');
  return (
    <div className="o-field o-inbox-item__field" data-readonly="" data-low={low || undefined} title={low ? t('item.lowConfidence') : undefined}>
      <span className="o-field__label">{label}</span>
      <div className="o-field__value">
        {children}
        {low && (
          <span className="o-inbox-item__low">
            <Shape s="warn" />
            {t('item.lowConfidence')}
          </span>
        )}
      </div>
    </div>
  );
}

function ReadFields({ item }: { item: Item }) {
  const { t } = useTranslation('inbox');
  const none = t('none');
  const f = item.fields;
  if (!f) return <p className="o-inbox__muted">{t('item.notRead')}</p>;
  const low = (k: 'totalCentimes' | 'documentDate' | 'reference') => f.lowConfidence.includes(k);
  return (
    <>
      <h2 className="o-inbox-item__subtitle">{t('item.read')}</h2>
      <div className="o-sheet__groups">
        <div className="o-sheet__group">
          <Field label={t('item.fields.readPartner')}>
            <span dir="auto">{f.partnerName ?? none}</span>
          </Field>
          <Field label={t('item.fields.partner')}>
            {item.partnerName ? (
              <span>
                {item.partnerName}
                {item.matchBasis && <span className="o-inbox__muted"> {t(`item.match.${item.matchBasis}`)}</span>}
              </span>
            ) : (
              <span className="o-inbox-item__new">
                <Shape s="warn" />
                {t('item.newPartner')}
              </span>
            )}
          </Field>
          <Field label={t('item.fields.ice')}>
            <span dir="ltr">{f.partnerIce ?? none}</span>
          </Field>
          <Field label={t('item.fields.reference')} low={low('reference')}>
            <span dir="auto">{f.reference ?? none}</span>
          </Field>
        </div>
        <div className="o-sheet__group">
          <Field label={t('item.fields.documentDate')} low={low('documentDate')}>
            <span dir="ltr">{f.documentDate ? dayText(f.documentDate) : none}</span>
          </Field>
          <Field label={t('item.fields.dueDate')}>
            <span dir="ltr">{f.dueDate ? dayText(f.dueDate) : none}</span>
          </Field>
          <Field label={t('item.fields.total')} low={low('totalCentimes')}>
            {f.totalCentimes === null ? none : <Money centimes={f.totalCentimes} />}
          </Field>
          <Field label={t('item.fields.vat')}>{f.vatCentimes === null ? none : <Money centimes={f.vatCentimes} />}</Field>
        </div>
      </div>
      {f.lines.length === 0 ? (
        <p className="o-inbox__muted">{t('item.noLines')}</p>
      ) : (
        <table className="o-list o-inbox-item__lines">
          <caption className="o-inbox-item__caption">{t('item.fields.lines')}</caption>
          <thead>
            <tr>
              <th className="o-list__head">{t('item.lines.description')}</th>
              <th className="o-list__head" data-num="">
                {t('item.lines.qty')}
              </th>
              <th className="o-list__head" data-num="">
                {t('item.lines.total')}
              </th>
            </tr>
          </thead>
          <tbody>
            {f.lines.map((l, i) => (
              <tr key={i} className="o-list__row">
                <td className="o-list__cell" dir="auto">
                  {l.description ?? none}
                </td>
                <td className="o-list__cell" data-num="">
                  {l.qty === undefined ? '' : formatQty(l.qty)}
                </td>
                <td className="o-list__cell" data-num="">
                  {l.totalCentimes === undefined ? '' : <Money centimes={l.totalCentimes} />}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

function DraftDialog({ item, busy, onConfirm, onClose }: { item: Item; busy: boolean; onConfirm: (supplierId: string | null) => void; onClose: () => void }) {
  const { t } = useTranslation('inbox');
  const granted = usePermissions();
  const id = useId();
  const canPick = granted.has('partners.view');
  const suppliers = useOp(suppliersList, { filters: ['active'], groupBy: null, search: null, sort: { field: 'name', dir: 'asc' }, offset: 0, limit: LIST_MAX, groupKey: null }, { enabled: canPick });
  const [choice, setChoice] = useState('');
  const [touched, setTouched] = useState(false);
  const needed = item.partnerId === null;
  const missing = needed && choice === '';
  return (
    <Dialog
      title={t('draftDialog.title')}
      onClose={onClose}
      buttons={[
        {
          label: t('draftDialog.confirm'),
          primary: true,
          disabled: busy,
          onClick: () => {
            setTouched(true);
            if (!missing) onConfirm(choice === '' ? null : choice);
          },
        },
        { label: t('draftDialog.cancel'), onClick: onClose },
      ]}
    >
      <div className="o-inbox-dialog">
        <p className="o-dialog__text">{t(item.class === 'delivery_slip' ? 'draftDialog.receipt' : 'draftDialog.bill')}</p>
        {item.partnerName && <p className="o-dialog__text">{t('draftDialog.matched', { name: item.partnerName })}</p>}
        {canPick && (
          <div className="o-field">
            <label className="o-field__label" htmlFor={id}>
              {t('draftDialog.supplier')}
            </label>
            <div className="o-field__value">
              {suppliers.isPending ? (
                <span className="o-inbox__muted" role="status">
                  {t('draftDialog.loading')}
                </span>
              ) : suppliers.isError ? (
                <ErrorState error={suppliers.error} onRetry={() => void suppliers.refetch()} />
              ) : suppliers.data.rows.length === 0 ? (
                <span className="o-inbox__muted">{t('draftDialog.noSuppliers')}</span>
              ) : (
                <select id={id} className="o-field__input" value={choice} aria-invalid={(touched && missing) || undefined} onChange={(e) => setChoice(e.target.value)}>
                  <option value="">{needed ? t('draftDialog.choose') : t('draftDialog.keepMatched')}</option>
                  {suppliers.data.rows.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>
        )}
        {touched && missing && (
          <p className="o-field__error" role="alert">
            {canPick ? t('draftDialog.needSupplier') : t('draftDialog.noSuppliers')}
          </p>
        )}
      </div>
    </Dialog>
  );
}

function ReclassDialog({ item, busy, onConfirm, onClose }: { item: Item; busy: boolean; onConfirm: (c: (typeof SETTABLE)[number]) => void; onClose: () => void }) {
  const { t } = useTranslation('inbox');
  const id = useId();
  const start = SETTABLE.find((c) => c === item.class) ?? 'other';
  const [cls, setCls] = useState<(typeof SETTABLE)[number]>(start);
  return (
    <Dialog
      title={t('reclassDialog.title')}
      onClose={onClose}
      buttons={[
        { label: t('reclassDialog.confirm'), primary: true, disabled: busy || cls === item.class, onClick: () => onConfirm(cls) },
        { label: t('reclassDialog.cancel'), onClick: onClose },
      ]}
    >
      <div className="o-inbox-dialog o-field">
        <label className="o-field__label" htmlFor={id}>
          {t('reclassDialog.label')}
        </label>
        <div className="o-field__value">
          <select id={id} className="o-field__input" value={cls} onChange={(e) => setCls(e.target.value as (typeof SETTABLE)[number])}>
            {SETTABLE.map((c) => (
              <option key={c} value={c}>
                {t(`class.${c}`)}
              </option>
            ))}
          </select>
        </div>
      </div>
    </Dialog>
  );
}

function RejectDialog({ busy, onConfirm, onClose }: { busy: boolean; onConfirm: () => void; onClose: () => void }) {
  const { t } = useTranslation('inbox');
  return (
    <Dialog
      title={t('rejectDialog.title')}
      onClose={onClose}
      buttons={[
        { label: t('rejectDialog.confirm'), destructive: true, disabled: busy, onClick: onConfirm },
        { label: t('rejectDialog.cancel'), onClick: onClose },
      ]}
    >
      <p className="o-dialog__text">{t('rejectDialog.body')}</p>
    </Dialog>
  );
}

/**
 * "Supprimer": one clientEventId for this dialog (BinEvent, kept on "Supprimer" again after an unknown outcome).
 * A failure stays in the dialog; success leaves it (the form goes back to the list with its notice).
 */
function BinDialog({ itemId, onDone, onClose }: { itemId: string; onDone: () => void; onClose: () => void }) {
  const { t } = useTranslation('inbox');
  const client = useApiClient();
  const queryClient = useQueryClient();
  const event = useRef(new BinEvent());
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<InboxCode | null>(null);
  async function go() {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setRefusal(null);
    try {
      await client.callOp(inboxBin, { clientEventId: event.current.current, id: itemId });
    } catch (e) {
      const code = inboxCode(e);
      event.current.afterFailure(code);
      setRefusal(code);
      // the item moved meanwhile (read, decided, gone): the page behind shows it as it now is
      if (code === 'already_decided' || code === 'not_ready' || code === 'not_found') await queryClient.invalidateQueries();
      sending.current = false;
      setBusy(false);
      return;
    }
    sending.current = false;
    setBusy(false);
    onDone();
  }
  return (
    <Dialog
      title={t('binDialog.title')}
      onClose={onClose}
      buttons={[
        { label: t('binDialog.confirm'), destructive: true, disabled: busy, onClick: () => void go() },
        { label: t('binDialog.cancel'), onClick: onClose },
      ]}
    >
      <div className="o-inbox-dialog">
        <p className="o-dialog__text">{t('binDialog.body')}</p>
        {refusal && (
          <p className="o-field__error" role="alert">
            {t(`errors.${refusal}`)}
          </p>
        )}
      </div>
    </Dialog>
  );
}

function Banner({ tone, children }: { tone: 'warning' | 'danger'; children: ReactNode }) {
  return (
    <p className="o-form-banner o-inbox-item__banner" role={tone === 'danger' ? 'alert' : 'status'} data-tone={tone}>
      <Shape s={tone === 'warning' ? 'warn' : 'danger'} />
      {children}
    </p>
  );
}

type Dialogs = 'draft' | 'reclass' | 'reject' | 'bin' | null;

export function ItemForm({ itemId, crumbs, onOpen, onBack }: { itemId: string; crumbs: (title: string) => Crumb[]; onOpen: (id: string) => void; onBack: () => void }) {
  const { t } = useTranslation('inbox');
  const client = useApiClient();
  const granted = usePermissions();
  const navigate = useNavigate();
  const q = useOp(inboxGet, { id: itemId });
  const write = useWrite();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<Dialogs>(null);

  const item = q.data;
  const title = item ? (item.reference ?? item.partnerName ?? item.readPartnerName ?? t('item.untitled', { date: localText(item.receivedAtLocal) })) : t('title');
  const head = <ControlPanel start={<Breadcrumbs crumbs={crumbs(title)} heading={!item} />} />;
  if (q.isPending || q.isError || !item)
    return (
      <div className="o-form-view o-inbox">
        {head}
        <div className="o-content">{q.isPending ? <Loading rows={6} /> : <ErrorState back="/a/inbox/boite" error={q.error} onRetry={() => void q.refetch()} message={q.error ? t(`errors.${inboxCode(q.error)}`) : undefined} />}</div>
      </div>
    );

  const acts = itemActions(item, granted);
  const close = () => setDialog(null);
  const reason = item.checkReason;
  // The gate banner already explains this specific reason. Keep other warnings visible.
  const repeatedReason = (item.hrGate === 'unknown' && reason === 'hr_gate_unknown')
    || (item.hrGate === 'hr' && reason === 'hr_routed');

  return (
    <div className="o-form-view o-inbox">
      {head}
      <div className="o-content o-form-bg">
        <div className="o-statusbar">
          <div className="o-statusbar__buttons">
            {canAcceptExternal(item, granted) && (
              <>
                <button type="button" className="o-btn o-btn--primary" disabled={write.busy} onClick={() => void write.run(() => client.callOp(inboxAcceptExternal, { id: item.id, accept: true }), 'acceptedExternal')}>
                  {t('actions.acceptExternal')}
                </button>
                <button type="button" className="o-btn o-btn--secondary" disabled={write.busy} onClick={() => void write.run(() => client.callOp(inboxAcceptExternal, { id: item.id, accept: false }), 'refusedExternal')}>
                  {t('actions.refuseExternal')}
                </button>
              </>
            )}
            {canConfirmNotHr(item, granted) && (
              <button type="button" className="o-btn o-btn--secondary" disabled={write.busy} onClick={() => void write.run(() => client.callOp(inboxConfirmNotHr, { id: item.id }), 'confirmedNotHr')}>
                {t('actions.confirmNotHr')}
              </button>
            )}
            {canReleaseFromRh(item, granted) && (
              <button type="button" className="o-btn o-btn--secondary" disabled={write.busy} onClick={() => void write.run(() => client.callOp(inboxReleaseFromRh, { id: item.id }), 'releasedFromRh')}>
                {t('actions.releaseFromRh')}
              </button>
            )}
            {acts.createDraft && (
              <button type="button" className="o-btn o-btn--primary" disabled={write.busy} onClick={() => (write.clear(), setDialog('draft'))}>
                {t('actions.createDraft')}
              </button>
            )}
            {!acts.createDraft && !acts.openLinked && !item.linkedId && item.class === 'supplier_invoice' && item.hrGate !== 'hr' && item.status !== 'rejected' && item.status !== 'done' && granted.has('purchases.draft') && (
              <button type="button" className="o-btn o-btn--primary" onClick={() => void navigate('/a/comptabilite/factures-fournisseurs/new')}>
                {t('actions.manualBill')}
              </button>
            )}
            {acts.openLinked && item.linkedId && (
              <button type="button" className="o-btn o-btn--primary" onClick={() => void navigate(linkedPath(acts.openLinked!, item.linkedId!))}>
                {t(acts.openLinked === 'bill' ? 'actions.openBill' : 'actions.openReceipt')}
              </button>
            )}
            {acts.reclassify && (
              <button type="button" className="o-btn o-btn--secondary" disabled={write.busy} onClick={() => (write.clear(), setDialog('reclass'))}>
                {t('actions.reclassify')}
              </button>
            )}
            {acts.retry && (
              <button type="button" className="o-btn o-btn--secondary" disabled={write.busy} onClick={() => void write.run(() => client.callOp(inboxRetry, { id: item.id }), 'retried')}>
                {t('actions.retry')}
              </button>
            )}
            {acts.reject && (
              <button type="button" className="o-btn o-btn--secondary" disabled={write.busy} onClick={() => (write.clear(), setDialog('reject'))}>
                <CloseIcon />{t('actions.reject')}
              </button>
            )}
            {canBin(item, granted) && (
              <button type="button" className="o-btn o-btn--secondary o-inbox-bin-btn" disabled={write.busy} onClick={() => (write.clear(), setDialog('bin'))}>
                <TrashIcon />{t('actions.bin')}
              </button>
            )}
          </div>
          <Steps status={item.status} />
        </div>
        {write.busy && (
          <p className="o-inbox__muted" role="status">
            {t('actions.working')}
          </p>
        )}
        {write.refusal && <Banner tone="danger">{t(`errors.${write.refusal}`)}</Banner>}
        {/* FW2 (MOS-UX-009): never a silent "Reçu": the reader's state and, when it will not read, the next step */}
        <ItemReaderStatus item={item} />
        {item.external && item.acceptedAtLocal === null && item.status !== 'rejected' && item.hrGate !== 'hr' && (
          <Banner tone="warning">{t('external.pending')}</Banner>
        )}
        {item.hrGate === 'unknown' && <Banner tone="warning">{t('hrGate.unknownBanner')}</Banner>}
        {item.hrGate === 'hr' && <Banner tone="warning">{t('hrGate.hrBanner')}</Banner>}
        {reason && !repeatedReason && <Banner tone="warning">{reasonKey(reason) === 'unknown' ? t('reason.unknown', { code: reason }) : t(`reason.${reasonKey(reason) as 'duplicate'}`)}</Banner>}
        {item.duplicateOf && (
          <p className="o-form-banner o-inbox-item__banner" role="status" data-tone="warning">
            <Shape s="warn" />
            {t('item.duplicateOf')}
            <button type="button" className="o-btn o-btn--link" onClick={() => onOpen(item.duplicateOf!)}>
              {t('item.openDuplicate')}
            </button>
          </p>
        )}
        <div className="o-inbox-item">
          <Pages key={item.id} item={item} />
          <div className="o-sheet o-inbox-item__sheet">
            <div className="o-sheet__title-label">
              <ClassLabel cls={item.class} />
            </div>
            <h1 className="o-sheet__title">{title}</h1>
            <div className="o-inbox-item__meta">
              <StatusBadge status={item.status} />
              {item.external && <span className="o-inbox__ext-badge">{t('external.badge')}</span>}
              <span>
                {t('item.receivedAt')} <span dir="ltr">{localText(item.receivedAtLocal)}</span>
              </span>
              <span>
                {t('item.sender')} {item.senderName ?? t('none')}
              </span>
              <span>{t(`item.channels.${item.channel}`)}</span>
              <span>{t('pages', { count: item.pages })}</span>
              {item.decidedAtLocal && (
                <span>
                  {t('item.decidedAt')} <span dir="ltr">{localText(item.decidedAtLocal)}</span>
                </span>
              )}
            </div>
            {item.note && (
              <Field label={t('item.note')}>
                <span dir="auto" className="o-inbox-item__note">
                  {item.note}
                </span>
              </Field>
            )}
            {item.full ? <ReadFields item={item} /> : <p className="o-inbox__muted o-inbox-item__own">{t('item.own')}</p>}
          </div>
        </div>
      </div>
      {dialog === 'draft' && <DraftDialog item={item} busy={write.busy} onClose={close} onConfirm={(supplierId) => void write.run(() => client.callOp(inboxCreateDraft, { id: item.id, supplierId }), 'draftDone').then(close)} />}
      {dialog === 'reclass' && <ReclassDialog item={item} busy={write.busy} onClose={close} onConfirm={(cls) => void write.run(() => client.callOp(inboxReclassify, { id: item.id, class: cls }), 'reclassified').then(close)} />}
      {dialog === 'reject' && <RejectDialog busy={write.busy} onClose={close} onConfirm={() => void write.run(() => client.callOp(inboxReject, { id: item.id }), 'rejected').then(close)} />}
      {dialog === 'bin' && (
        <BinDialog
          itemId={item.id}
          onClose={close}
          onDone={() => {
            close();
            toast.success(t('actions.binned'));
            onBack();
            void queryClient.invalidateQueries();
          }}
        />
      )}
    </div>
  );
}
