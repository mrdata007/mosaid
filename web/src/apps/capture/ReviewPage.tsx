// "À valider" review screen for Mosaid Capture (Section 4 & 4.1).
// Wired strictly to @erp/contract CaptureRow / CaptureReading / CaptureApproveFields.
// Tabs: À valider | En attente RH | Traités.
// Split pane on desktop (>= 960px), stacked top-photo / bottom-form on mobile (390x844).
import { inboxConfirmNotHr, inboxCreateDraft, inboxGet } from '@erp/contract';
import { DateInput } from '../../views/form/DateInput';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { apiBase } from '../../api/transport';
import { usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { ErrorState, Loading, useToast } from '../../views/states/states';
import { useOpenable } from '../links';
import { PageTitle } from '../page-title';
import { recordPath } from '../record-links';
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  InfoCircleIcon,
  PlusIcon,
  ShieldCheckIcon,
  XMarkIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from './icons';
import {
  captureErrorKey,
  centimesToEditable,
  formatCaptureMoney,
  formatWesternDate,
  isLowConfidence,
  isValidStockRange,
  localizeStockUnit,
  normalizeWesternDigits,
  parseDhToCentimes,
  parseNonNegInt,
  parseOptionalDhToCentimes,
  parseOptionalQty,
  parseOptionalVatPercentToBp,
} from './logic';
import {
  captureApprove,
  captureGet,
  captureList,
  captureReject,
  type CaptureMode,
  type CaptureRow,
} from './ops';

type TabId = 'to_validate' | 'waiting_hr' | 'done';
const TABS: readonly TabId[] = ['to_validate', 'waiting_hr', 'done'];
const COUNT_LIMIT = 100;

function fileUrl(fileId: string): string {
  return `${apiBase()}/v1/files/${encodeURIComponent(fileId)}`;
}

function isRowDecided(row: Pick<CaptureRow, 'review' | 'status'>): boolean {
  return (
    row.review === 'approved' ||
    row.review === 'rejected' ||
    row.review === 'drafted' ||
    row.status === 'done' ||
    row.status === 'rejected' ||
    row.status === 'drafted'
  );
}

function isRowWaitingHr(row: Pick<CaptureRow, 'hrGate'>): boolean {
  return row.hrGate === 'unknown' || row.hrGate === 'pending';
}

function isRowReading(row: Pick<CaptureRow, 'review' | 'status'>): boolean {
  return row.review === 'reading' || row.status === 'received' || row.status === 'reading';
}

function inboxItemLink(id: string): string {
  return `/a/inbox/boite?item=${encodeURIComponent(id)}`;
}

const KNOWN_INVOICE_REASONS = new Set([
  'no_supplier',
  'partner_suggested',
  'low_confidence',
  'duplicate',
  'duplicate_ref',
  'bad_reading',
  'unreadable',
  'capture_review',
]);

function draftLink(row: Pick<CaptureRow, 'linkedId' | 'linkedType'>): string | null {
  if (!row.linkedId) return null;
  if (row.linkedType === 'receipt') return `/a/inventaire/receptions/${encodeURIComponent(row.linkedId)}`;
  return `/a/comptabilite/factures-fournisseurs/${encodeURIComponent(row.linkedId)}`;
}

function rowTitle(row: CaptureRow): string | null {
  const r = row.reading;
  if (r?.mode === 'receipt' && r.merchantName) return normalizeWesternDigits(r.merchantName);
  if (r?.mode === 'stock_photo' && r.locationHint) return normalizeWesternDigits(r.locationHint);
  if (r?.mode === 'handwritten' && r.title) return normalizeWesternDigits(r.title);
  return row.note ? normalizeWesternDigits(row.note) : null;
}

function LowBadge() {
  const { t } = useTranslation('capture');
  return (
    <span className="mo-cap-low-pill" data-testid="low-confidence-badge">
      <AlertTriangleIcon />
      {t('review.lowConfidenceBadge')}
    </span>
  );
}

function StatusPill({ item }: { item: Pick<CaptureRow, 'status' | 'hrGate' | 'review'> }) {
  const { t } = useTranslation('capture');
  if (item.hrGate === 'unknown') {
    return <span className="mo-cap-pill mo-cap-pill--warn">{t('review.status.waiting_hr')}</span>;
  }
  if (item.hrGate === 'pending') {
    return <span className="mo-cap-pill mo-cap-pill--neutral">{t('review.status.hr_check')}</span>;
  }
  if (item.review === 'approved') {
    return <span className="mo-cap-pill mo-cap-pill--ok">{t('review.status.approved')}</span>;
  }
  if (item.review === 'drafted' || item.status === 'drafted') {
    return <span className="mo-cap-pill mo-cap-pill--info">{t('review.status.drafted')}</span>;
  }
  if (item.review === 'rejected' || item.status === 'rejected') {
    return <span className="mo-cap-pill mo-cap-pill--danger">{t('review.status.rejected')}</span>;
  }
  if (item.review === 'reading' || item.status === 'reading') {
    return <span className="mo-cap-pill mo-cap-pill--info">{t('review.status.reading')}</span>;
  }
  if (item.review === 'not_read' || item.status === 'not_read') {
    return <span className="mo-cap-pill mo-cap-pill--neutral">{t('review.status.not_read')}</span>;
  }
  if (item.status === 'done') {
    return <span className="mo-cap-pill mo-cap-pill--ok">{t('review.status.done')}</span>;
  }
  return <span className="mo-cap-pill mo-cap-pill--info">{t('review.status.needs_check')}</span>;
}

function DocumentViewer({ files }: { files: NonNullable<CaptureRow['files']> }) {
  const { t } = useTranslation('capture');
  const [pageIdx, setPageIdx] = useState(0);
  const [zoom, setZoom] = useState(100);
  const [broken, setBroken] = useState<Record<string, boolean>>({});

  const current = files[Math.min(pageIdx, Math.max(files.length - 1, 0))];
  if (!current) {
    return (
      <div className="mo-cap-viewer">
        <div className="mo-cap-viewer__bar">
          <span className="mo-cap-viewer__title">{t('review.viewer.title')}</span>
        </div>
        <div className="mo-cap-viewer__stage">
          <p className="mo-cap-empty__body">{t('review.viewer.noPreview')}</p>
        </div>
      </div>
    );
  }

  const url = fileUrl(current.fileId);
  const isPdf = current.mime === 'application/pdf';

  return (
    <section className="mo-cap-viewer" aria-label={t('review.viewer.title')}>
      <div className="mo-cap-viewer__bar">
        <span className="mo-cap-viewer__title">{t('review.viewer.title')}</span>
        <div className="mo-cap-viewer__controls">
          {!isPdf && (
            <>
              <button
                type="button"
                className="mo-cap__btn mo-cap__btn--secondary mo-cap__btn--sm"
                aria-label={t('review.viewer.zoomOut')}
                disabled={zoom <= 100}
                onClick={() => setZoom((z) => Math.max(100, z - 25))}
              >
                <ZoomOutIcon />
              </button>
              <span className="mo-cap-viewer__zoom">{t('review.viewer.zoomPct', { pct: zoom })}</span>
              <button
                type="button"
                className="mo-cap__btn mo-cap__btn--secondary mo-cap__btn--sm"
                aria-label={t('review.viewer.zoomIn')}
                disabled={zoom >= 225}
                onClick={() => setZoom((z) => Math.min(225, z + 25))}
              >
                <ZoomInIcon />
              </button>
            </>
          )}
          {files.length > 1 && (
            <>
              <button
                type="button"
                className="mo-cap__btn mo-cap__btn--secondary mo-cap__btn--sm"
                aria-label={t('review.viewer.prevPage')}
                disabled={pageIdx <= 0}
                onClick={() => setPageIdx((i) => Math.max(0, i - 1))}
              >
                {t('review.viewer.prevGlyph')}
              </button>
              <span className="mo-cap-viewer__zoom">
                {t('review.viewer.page', { n: pageIdx + 1, total: files.length })}
              </span>
              <button
                type="button"
                className="mo-cap__btn mo-cap__btn--secondary mo-cap__btn--sm"
                aria-label={t('review.viewer.nextPage')}
                disabled={pageIdx >= files.length - 1}
                onClick={() => setPageIdx((i) => Math.min(files.length - 1, i + 1))}
              >
                {t('review.viewer.nextGlyph')}
              </button>
            </>
          )}
        </div>
      </div>
      {/* zoomed, the page scrolls: the keyboard must be able to reach it */}
      <div className="mo-cap-viewer__stage" tabIndex={0} role="group" aria-label={t('review.viewer.title')}>
        {isPdf ? (
          <iframe className="mo-cap-viewer__pdf" src={url} sandbox="" title={t('review.viewer.pdfTitle', { n: pageIdx + 1 })} />
        ) : broken[current.fileId] ? (
          <p className="mo-cap-empty__body">{t('review.viewer.noPreview')}</p>
        ) : (
          <img
            src={url}
            alt={t('review.viewer.imgAlt', { n: pageIdx + 1 })}
            className="mo-cap-viewer__img"
            style={{ inlineSize: `${zoom}%` }}
            onError={() => setBroken((b) => ({ ...b, [current.fileId]: true }))}
          />
        )}
      </div>
    </section>
  );
}

// ---- Editable Receipt Form (ONLY fields sent in CaptureApproveExpenseFields) ----
interface ReceiptDraft {
  date: string;
  vat: string;
  vatRate: string;
  ttc: string;
}

function initReceiptDraft(detail: CaptureRow): ReceiptDraft {
  const reading = detail.reading?.mode === 'receipt' ? detail.reading : null;
  const approved = detail.approved ?? null;
  const str = (v: unknown) => normalizeWesternDigits(typeof v === 'string' ? v : '');
  const cent = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) ? centimesToEditable(v) : '');
  const vatBpRaw = typeof approved?.vat_rate_bp === 'number' ? approved.vat_rate_bp : reading?.vatRateBp;
  const vatRate =
    typeof vatBpRaw === 'number' && Number.isSafeInteger(vatBpRaw)
      ? normalizeWesternDigits(String(vatBpRaw / 100)).replace('.', ',')
      : '';
  return {
    date: str(approved?.expense_date ?? reading?.date),
    vat: cent(approved?.vat_centimes ?? reading?.vatCentimes),
    vatRate,
    ttc: cent(approved?.total_centimes ?? reading?.ttcCentimes),
  };
}

// ---- Editable Stock Photo Form ----
interface StockItemDraft {
  key: string;
  label: string;
  unit: string;
  estimate: string;
  min: string;
  max: string;
  confidence: number;
}

function initStockDraft(detail: CaptureRow): { locationHint: string; items: StockItemDraft[] } {
  const reading = detail.reading?.mode === 'stock_photo' ? detail.reading : null;
  const approved = detail.approved ?? null;
  const rawItems = Array.isArray(approved?.items) ? approved.items : (reading?.items ?? []);
  const locationRaw =
    typeof approved?.location_hint === 'string' ? approved.location_hint : (reading?.locationHint ?? '');
  return {
    locationHint: normalizeWesternDigits(locationRaw),
    items: rawItems.map((raw, idx) => {
      const it = (raw ?? {}) as Record<string, unknown>;
      return {
        key: `s-${idx}`,
        label: typeof it.label === 'string' ? normalizeWesternDigits(it.label) : '',
        unit: typeof it.unit === 'string' ? normalizeWesternDigits(it.unit) : '',
        estimate: typeof it.estimate === 'number' ? String(it.estimate) : '',
        min: typeof it.min === 'number' ? String(it.min) : '',
        max: typeof it.max === 'number' ? String(it.max) : '',
        confidence: typeof it.confidence === 'number' ? it.confidence : 1,
      };
    }),
  };
}

// ---- Editable Handwritten Form ----
interface HandwrittenLineDraft {
  key: string;
  text: string;
  qty: string;
  unit: string;
  amount: string;
  confidence: number;
}

function initHandwrittenDraft(detail: CaptureRow): {
  title: string;
  date: string;
  noteText: string;
  target: 'note' | 'stock_suggestion';
  lines: HandwrittenLineDraft[];
} {
  const reading = detail.reading?.mode === 'handwritten' ? detail.reading : null;
  const approved = detail.approved ?? null;
  const rawLines = Array.isArray(approved?.lines) ? approved.lines : (reading?.lines ?? []);
  const defaultTarget =
    detail.target === 'stock_suggestion' || reading?.suggestedTarget === 'stock_suggestion'
      ? 'stock_suggestion'
      : 'note';
  const titleRaw = typeof approved?.title === 'string' ? approved.title : (reading?.title ?? '');
  const dateRaw = typeof approved?.date === 'string' ? approved.date : (reading?.date ?? '');
  const noteRaw =
    typeof approved?.note_text === 'string' ? approved.note_text : (reading?.noteText ?? '');
  return {
    title: normalizeWesternDigits(titleRaw),
    date: normalizeWesternDigits(dateRaw),
    noteText: normalizeWesternDigits(noteRaw),
    target: defaultTarget,
    lines: rawLines.map((raw, idx) => {
      const ln = (raw ?? {}) as Record<string, unknown>;
      const rawAmount =
        typeof ln.amount_centimes === 'number'
          ? ln.amount_centimes
          : typeof ln.amountCentimes === 'number'
            ? ln.amountCentimes
            : null;
      return {
        key: `h-${idx}`,
        text: typeof ln.text === 'string' ? normalizeWesternDigits(ln.text) : '',
        qty: ln.qty !== null && ln.qty !== undefined ? normalizeWesternDigits(String(ln.qty)) : '',
        unit: typeof ln.unit === 'string' ? normalizeWesternDigits(ln.unit) : '',
        amount: rawAmount !== null && Number.isSafeInteger(rawAmount) ? centimesToEditable(rawAmount) : '',
        confidence: typeof ln.confidence === 'number' ? ln.confidence : 1,
      };
    }),
  };
}

function confidenceMap(detail: CaptureRow): Record<string, number> {
  const r = detail.reading;
  if (!r || typeof r.confidence !== 'object' || r.confidence === null) return {};
  return r.confidence as Record<string, number>;
}

function InvoicePreview({
  detail,
  existingDraftHref,
}: {
  detail: CaptureRow;
  existingDraftHref: string | null;
}) {
  const { t } = useTranslation('capture');
  const q = useOp(inboxGet, { id: detail.id });

  if (q.isPending) return <Loading rows={3} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;

  const item = q.data;
  const f = item.fields;
  const supplierName = item.partnerName ?? f?.partnerName ?? null;
  const reference = f?.reference ?? item.reference ?? null;
  const invoiceDate = f?.documentDate ? formatWesternDate(f.documentDate) : null;
  const ice = f?.partnerIce ?? null;
  const ttc = f?.totalCentimes ?? item.totalCentimes ?? null;
  const vat = f?.vatCentimes ?? null;
  const ht = ttc !== null && vat !== null && ttc >= vat ? ttc - vat : null;
  const lowFields = f?.lowConfidence ?? [];
  const checkReason = item.checkReason;
  const warningMessage = checkReason
    ? KNOWN_INVOICE_REASONS.has(checkReason)
      ? t(`review.invoice.reasons.${checkReason}` as 'review.invoice.reasons.capture_review')
      : t('review.invoice.reasonFallback', { code: checkReason })
    : null;

  return (
    <>
      {warningMessage && (
        <div className="mo-cap-notice mo-cap-notice--warn" role="status" data-testid="invoice-warning-banner">
          <AlertTriangleIcon />
          <div>
            <strong>{t('review.invoice.warningTitle')}</strong>
            <p style={{ margin: '4px 0 0' }}>{warningMessage}</p>
          </div>
        </div>
      )}

      <div className="mo-cap-summary" data-testid="invoice-reading-summary">
        <dl className="mo-cap-kv">
          <div className="mo-cap-kv__item">
            <dt>{t('review.invoice.supplier')}</dt>
            <dd data-testid="invoice-supplier-name">{supplierName ? normalizeWesternDigits(supplierName) : '—'}</dd>
          </div>
          <div className="mo-cap-kv__item" data-low={lowFields.includes('documentDate') ? 'true' : undefined}>
            <dt className="mo-cap-kv__head">
              <span>{t('review.invoice.date')}</span>
              {lowFields.includes('documentDate') && <LowBadge />}
            </dt>
            <dd data-testid="invoice-date">{invoiceDate || '—'}</dd>
          </div>
          {reference && (
            <div className="mo-cap-kv__item" data-low={lowFields.includes('reference') ? 'true' : undefined}>
              <dt className="mo-cap-kv__head">
                <span>{t('review.invoice.number')}</span>
                {lowFields.includes('reference') && <LowBadge />}
              </dt>
              <dd>{normalizeWesternDigits(reference)}</dd>
            </div>
          )}
          {ice && (
            <div className="mo-cap-kv__item">
              <dt>{t('review.invoice.ice')}</dt>
              <dd dir="ltr">{normalizeWesternDigits(ice)}</dd>
            </div>
          )}
          {ht !== null && (
            <div className="mo-cap-kv__item">
              <dt>{t('review.invoice.ht')}</dt>
              <dd data-testid="invoice-ht">{formatCaptureMoney(ht)}</dd>
            </div>
          )}
          {vat !== null && (
            <div className="mo-cap-kv__item">
              <dt>{t('review.invoice.vat')}</dt>
              <dd data-testid="invoice-vat">{formatCaptureMoney(vat)}</dd>
            </div>
          )}
          {ttc !== null && (
            <div className="mo-cap-kv__item" data-low={lowFields.includes('totalCentimes') ? 'true' : undefined}>
              <dt className="mo-cap-kv__head">
                <span>{t('review.invoice.ttc')}</span>
                {lowFields.includes('totalCentimes') && <LowBadge />}
              </dt>
              <dd data-testid="invoice-ttc">{formatCaptureMoney(ttc)}</dd>
            </div>
          )}
        </dl>
      </div>

      <div className="mo-cap-notice" role="note">
        <InfoCircleIcon />
        <span>{t('review.invoice.notice')}</span>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
        <Link to={inboxItemLink(detail.id)} className="mo-cap__btn mo-cap__btn--secondary" data-testid="invoice-open-inbox-link">
          {t('review.actions.openInbox')}
        </Link>
        {existingDraftHref && (
          <Link to={existingDraftHref} className="mo-cap__btn mo-cap__btn--secondary">
            {t('review.invoice.openDraft')}
          </Link>
        )}
      </div>
    </>
  );
}

function ReviewForm({
  detail,
  canProcess,
  onMutated,
}: {
  detail: CaptureRow;
  canProcess: boolean;
  onMutated: (nextTab?: TabId) => void;
}) {
  const { t } = useTranslation('capture');
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();

  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [confirmRejectOpen, setConfirmRejectOpen] = useState(false);
  const submittingRef = useRef(false);
  const approveEventRef = useRef<string>(crypto.randomUUID());

  const [receipt, setReceipt] = useState<ReceiptDraft>(() => initReceiptDraft(detail));
  const [stock, setStock] = useState(() => initStockDraft(detail));
  const [hw, setHw] = useState(() => initHandwrittenDraft(detail));

  const conf = confidenceMap(detail);
  const readOnly = !canProcess;
  const existingDraftHref = draftLink(detail);
  // 1595: where the approved receipt is confirmed; no link for a person without that page
  const expensesHref = useOpenable()('/a/finance/depenses');
  const receiptReading = detail.reading?.mode === 'receipt' ? detail.reading : null;

  async function runApprove() {
    if (submittingRef.current) return;
    setErrorKey(null);

    if (detail.mode === 'invoice') {
      submittingRef.current = true;
      setBusy(true);
      try {
        await client.callOp(inboxCreateDraft, { id: detail.id, supplierId: null });
        await queryClient.invalidateQueries();
        toast.success(t('review.invoice.draftCreated'));
        onMutated('done');
      } catch (err) {
        setErrorKey(captureErrorKey(err));
      } finally {
        submittingRef.current = false;
        setBusy(false);
      }
      return;
    }

    let target: 'expense' | 'note' | 'stock_suggestion';
    let fields:
      | {
          total_centimes: number;
          vat_centimes?: number;
          vat_rate_bp?: number;
          expense_date?: string;
        }
      | {
          location_hint: string | null;
          items: { label: string; estimate: number; min: number; max: number; unit: string | null }[];
        }
      | {
          title: string | null;
          date: string | null;
          note_text: string | null;
          lines: { text: string; qty: number | null; unit: string | null; amount_centimes?: number }[];
        };

    if (detail.mode === 'receipt') {
      const ttcCentimes = parseDhToCentimes(receipt.ttc);
      const vatCentimes = parseOptionalDhToCentimes(receipt.vat);
      const vatRateBp = parseOptionalVatPercentToBp(receipt.vatRate);
      if (ttcCentimes === null || ttcCentimes <= 0 || vatCentimes === null || vatRateBp === null) {
        setErrorKey('errors.invalidAmount');
        return;
      }
      const dateVal = normalizeWesternDigits(receipt.date).trim();
      target = 'expense';
      fields = {
        total_centimes: ttcCentimes,
        ...(vatCentimes !== undefined ? { vat_centimes: vatCentimes } : {}),
        ...(vatRateBp !== undefined ? { vat_rate_bp: vatRateBp } : {}),
        ...(dateVal !== '' ? { expense_date: dateVal } : {}),
      };
    } else if (detail.mode === 'stock_photo') {
      if (stock.items.length === 0) {
        setErrorKey('errors.emptyStockItems');
        return;
      }
      const parsedItems = [];
      for (const it of stock.items) {
        const min = parseNonNegInt(it.min);
        const estimate = parseNonNegInt(it.estimate);
        const max = parseNonNegInt(it.max);
        if (min === null || estimate === null || max === null || !isValidStockRange(min, estimate, max)) {
          setErrorKey('errors.invalidRange');
          return;
        }
        const label = normalizeWesternDigits(it.label).trim();
        if (!label) {
          setErrorKey('errors.emptyStockItems');
          return;
        }
        parsedItems.push({
          label,
          estimate,
          min,
          max,
          unit: normalizeWesternDigits(it.unit).trim() || null,
        });
      }
      target = 'stock_suggestion';
      fields = {
        location_hint: normalizeWesternDigits(stock.locationHint).trim() || null,
        items: parsedItems,
      };
    } else {
      const parsedLines: { text: string; qty: number | null; unit: string | null; amount_centimes?: number }[] = [];
      for (const ln of hw.lines) {
        const text = normalizeWesternDigits(ln.text).trim();
        if (!text) continue;
        const qty = parseOptionalQty(ln.qty);
        if (qty === null) {
          setErrorKey('errors.invalidQty');
          return;
        }
        const amountCentimes = parseOptionalDhToCentimes(ln.amount);
        if (amountCentimes === null) {
          setErrorKey('errors.invalidAmount');
          return;
        }
        parsedLines.push({
          text,
          qty: qty ?? null,
          unit: normalizeWesternDigits(ln.unit).trim() || null,
          ...(amountCentimes !== undefined ? { amount_centimes: amountCentimes } : {}),
        });
      }
      target = hw.target;
      const noteTextTrimmed = normalizeWesternDigits(hw.noteText).trim();
      fields = {
        title: normalizeWesternDigits(hw.title).trim() || null,
        date: normalizeWesternDigits(hw.date).trim() || null,
        note_text: noteTextTrimmed || null,
        lines: parsedLines,
      };
    }

    submittingRef.current = true;
    setBusy(true);
    try {
      await client.callOp(captureApprove, {
        clientEventId: approveEventRef.current,
        id: detail.id,
        target,
        fields,
      });
      await queryClient.invalidateQueries();
      toast.success(t('review.actions.approvedToast'));
      approveEventRef.current = crypto.randomUUID();
      onMutated('done');
    } catch (err) {
      setErrorKey(captureErrorKey(err));
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  }

  async function runReject() {
    if (submittingRef.current) return;
    setConfirmRejectOpen(false);
    submittingRef.current = true;
    setBusy(true);
    setErrorKey(null);
    try {
      await client.callOp(captureReject, { id: detail.id });
      await queryClient.invalidateQueries();
      toast.success(t('review.actions.rejectedToast'));
      onMutated('done');
    } catch (err) {
      setErrorKey(captureErrorKey(err));
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      <div className="mo-cap-card" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
        <div className="mo-cap-form__head">
          <div>
            <span className="mo-cap-qitem__mode">{t(`modes.${detail.mode}.label`)}</span>
            <h2 className="mo-cap-form__title">
              {detail.mode === 'receipt' && t('review.receipt.sectionTitle')}
              {detail.mode === 'stock_photo' && t('review.stock.sectionTitle')}
              {detail.mode === 'handwritten' && t('review.handwritten.sectionTitle')}
              {detail.mode === 'invoice' && t('review.invoice.sectionTitle')}
            </h2>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <StatusPill item={detail} />
            {(detail.lowCount ?? Object.values(conf).filter((c) => isLowConfidence(c)).length) > 0 && (
              <span className="mo-cap-low-pill">
                <AlertTriangleIcon />
                {t('review.lowConfidenceSummary', {
                  count: detail.lowCount ?? Object.values(conf).filter((c) => isLowConfidence(c)).length,
                })}
              </span>
            )}
          </div>
        </div>

        {/* RECEIPT FORM: read-only detected details + strictly editable CaptureApproveExpenseFields */}
        {detail.mode === 'receipt' && (
          <>
            <div className="mo-cap-summary" data-testid="receipt-detected-summary">
              <h3 className="mo-cap-summary__title">{t('review.receipt.detectedTitle')}</h3>
              <dl className="mo-cap-kv">
                <div className="mo-cap-kv__item" data-low={isLowConfidence(conf.merchantName) ? 'true' : undefined}>
                  <dt className="mo-cap-kv__head">
                    <span>{t('review.receipt.merchant')}</span>
                    {isLowConfidence(conf.merchantName) && <LowBadge />}
                  </dt>
                  <dd data-testid="receipt-detected-merchant">
                    {receiptReading?.merchantName ? normalizeWesternDigits(receiptReading.merchantName) : '—'}
                  </dd>
                </div>
                <div className="mo-cap-kv__item" data-low={isLowConfidence(conf.ice) ? 'true' : undefined}>
                  <dt className="mo-cap-kv__head">
                    <span>{t('review.receipt.ice')}</span>
                    {isLowConfidence(conf.ice) && <LowBadge />}
                  </dt>
                  <dd dir="ltr">{receiptReading?.ice ? normalizeWesternDigits(receiptReading.ice) : '—'}</dd>
                </div>
                <div className="mo-cap-kv__item" data-low={isLowConfidence(conf.htCentimes) ? 'true' : undefined}>
                  <dt className="mo-cap-kv__head">
                    <span>{t('review.receipt.ht')}</span>
                    {isLowConfidence(conf.htCentimes) && <LowBadge />}
                  </dt>
                  <dd>
                    {typeof receiptReading?.htCentimes === 'number'
                      ? formatCaptureMoney(receiptReading.htCentimes)
                      : '—'}
                  </dd>
                </div>
                <div className="mo-cap-kv__item">
                  <dt>{t('review.receipt.category')}</dt>
                  <dd>{receiptReading?.categoryHint ? normalizeWesternDigits(receiptReading.categoryHint) : '—'}</dd>
                </div>
                {detail.note && (
                  <div className="mo-cap-kv__item" style={{ gridColumn: '1 / -1' }}>
                    <dt>{t('review.receipt.note')}</dt>
                    <dd>{normalizeWesternDigits(detail.note)}</dd>
                  </div>
                )}
              </dl>
              <p className="mo-cap-summary__hint">{t('review.receipt.detectedHint')}</p>
            </div>

            <div className="mo-cap-grid2">
              <div className="mo-cap-field" data-low={isLowConfidence(conf.date) ? 'true' : undefined}>
                <div className="mo-cap-field__head">
                  <label className="mo-cap-field__label" htmlFor="cap-date">{t('review.receipt.date')}</label>
                  {isLowConfidence(conf.date) && <LowBadge />}
                </div>
                <DateInput id="cap-date" disabled={readOnly} value={receipt.date || null} onChange={(v) => setReceipt((r) => ({ ...r, date: v ?? '' }))} />
              </div>
              <div className="mo-cap-field" data-low={isLowConfidence(conf.ttcCentimes) ? 'true' : undefined}>
                <div className="mo-cap-field__head">
                  <label className="mo-cap-field__label" htmlFor="cap-ttc">{t('review.receipt.ttc')}</label>
                  {isLowConfidence(conf.ttcCentimes) && <LowBadge />}
                </div>
                <input
                  id="cap-ttc"
                  type="text"
                  inputMode="decimal"
                  className="mo-cap-input"
                  readOnly={readOnly}
                  value={receipt.ttc}
                  onChange={(e) => setReceipt((r) => ({ ...r, ttc: normalizeWesternDigits(e.target.value) }))}
                />
              </div>
            </div>
            <div className="mo-cap-grid2">
              <div className="mo-cap-field" data-low={isLowConfidence(conf.vatCentimes) ? 'true' : undefined}>
                <div className="mo-cap-field__head">
                  <label className="mo-cap-field__label" htmlFor="cap-vat">{t('review.receipt.vat')}</label>
                  {isLowConfidence(conf.vatCentimes) && <LowBadge />}
                </div>
                <input
                  id="cap-vat"
                  type="text"
                  inputMode="decimal"
                  className="mo-cap-input"
                  readOnly={readOnly}
                  value={receipt.vat}
                  onChange={(e) => setReceipt((r) => ({ ...r, vat: normalizeWesternDigits(e.target.value) }))}
                />
              </div>
              <div className="mo-cap-field" data-low={isLowConfidence(conf.vatRateBp) ? 'true' : undefined}>
                <div className="mo-cap-field__head">
                  <label className="mo-cap-field__label" htmlFor="cap-vat-rate">{t('review.receipt.vatRate')}</label>
                  {isLowConfidence(conf.vatRateBp) && <LowBadge />}
                </div>
                <input
                  id="cap-vat-rate"
                  type="text"
                  inputMode="decimal"
                  className="mo-cap-input"
                  readOnly={readOnly}
                  value={receipt.vatRate}
                  onChange={(e) => setReceipt((r) => ({ ...r, vatRate: normalizeWesternDigits(e.target.value) }))}
                />
              </div>
            </div>
            <div className="mo-cap-notice" role="note">
              <InfoCircleIcon />
              <div>
                {t('review.receipt.notice')}
                {expensesHref && (
                  <div style={{ marginBlockStart: '8px' }}>
                    <Link to={expensesHref} className="mo-cap__btn mo-cap__btn--secondary mo-cap__btn--sm">
                      {t('review.receipt.approvedLink')}
                    </Link>
                  </div>
                )}
              </div>
            </div>
          </>
        )}

              {/* STOCK PHOTO FORM */}
              {detail.mode === 'stock_photo' && (
                <>
                  <div className="mo-cap-field">
                    <label className="mo-cap-field__label" htmlFor="cap-location">{t('review.stock.location')}</label>
                    <input
                      dir="auto"
                      id="cap-location"
                      type="text"
                      className="mo-cap-input"
                      readOnly={readOnly}
                      value={stock.locationHint}
                      onChange={(e) => setStock((s) => ({ ...s, locationHint: normalizeWesternDigits(e.target.value) }))}
                    />
                  </div>

                  {stock.items.map((it, idx) => {
                    const low = isLowConfidence(it.confidence);
                    const min = parseNonNegInt(it.min) ?? 0;
                    const est = parseNonNegInt(it.estimate) ?? 0;
                    const max = parseNonNegInt(it.max) ?? 0;
                    const badRange = it.min !== '' && it.estimate !== '' && it.max !== '' && !isValidStockRange(min, est, max);
                    const unit = localizeStockUnit(it.unit, t);
                    return (
                      <div key={it.key} className="mo-cap-stock-card" data-low={low ? 'true' : undefined}>
                        <div className="mo-cap-stock-card__range">
                          <span className="mo-cap-stock-card__formula" data-testid={`stock-range-${idx}`}>
                            <bdi>{t('review.stock.rangeDisplay', { estimate: est, min, max, unit })}</bdi>
                          </span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            {low && <LowBadge />}
                            {!readOnly && stock.items.length > 1 && (
                              <button
                                type="button"
                                className="mo-cap-file__remove"
                                aria-label={t('review.stock.removeItem')}
                                onClick={() => setStock((s) => ({ ...s, items: s.items.filter((x) => x.key !== it.key) }))}
                              >
                                <XMarkIcon />
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="mo-cap-grid2">
                          <div className="mo-cap-field">
                            <label className="mo-cap-field__label" htmlFor={`stock-lbl-${idx}`}>{t('review.stock.labelField')}</label>
                            <input
                              dir="auto"
                      id={`stock-lbl-${idx}`}
                              type="text"
                              className="mo-cap-input"
                              readOnly={readOnly}
                              value={it.label}
                              onChange={(e) =>
                                setStock((s) => ({
                                  ...s,
                                  items: s.items.map((x) => (x.key === it.key ? { ...x, label: normalizeWesternDigits(e.target.value) } : x)),
                                }))
                              }
                            />
                          </div>
                          <div className="mo-cap-field">
                            <label className="mo-cap-field__label" htmlFor={`stock-unit-${idx}`}>{t('review.stock.unitField')}</label>
                            <input
                              id={`stock-unit-${idx}`}
                              type="text"
                              className="mo-cap-input"
                              readOnly={readOnly}
                              value={it.unit}
                              onChange={(e) =>
                                setStock((s) => ({
                                  ...s,
                                  items: s.items.map((x) => (x.key === it.key ? { ...x, unit: normalizeWesternDigits(e.target.value) } : x)),
                                }))
                              }
                            />
                          </div>
                        </div>
                        <div className="mo-cap-grid3">
                          <div className="mo-cap-field">
                            <label className="mo-cap-field__label" htmlFor={`stock-min-${idx}`}>{t('review.stock.minField')}</label>
                            <input
                              id={`stock-min-${idx}`}
                              type="text"
                              inputMode="numeric"
                              className="mo-cap-input"
                              readOnly={readOnly}
                              value={it.min}
                              onChange={(e) =>
                                setStock((s) => ({
                                  ...s,
                                  items: s.items.map((x) => (x.key === it.key ? { ...x, min: normalizeWesternDigits(e.target.value) } : x)),
                                }))
                              }
                            />
                          </div>
                          <div className="mo-cap-field">
                            <label className="mo-cap-field__label" htmlFor={`stock-est-${idx}`}>{t('review.stock.estimateField')}</label>
                            <input
                              id={`stock-est-${idx}`}
                              type="text"
                              inputMode="numeric"
                              className="mo-cap-input"
                              readOnly={readOnly}
                              value={it.estimate}
                              onChange={(e) =>
                                setStock((s) => ({
                                  ...s,
                                  items: s.items.map((x) => (x.key === it.key ? { ...x, estimate: normalizeWesternDigits(e.target.value) } : x)),
                                }))
                              }
                            />
                          </div>
                          <div className="mo-cap-field">
                            <label className="mo-cap-field__label" htmlFor={`stock-max-${idx}`}>{t('review.stock.maxField')}</label>
                            <input
                              id={`stock-max-${idx}`}
                              type="text"
                              inputMode="numeric"
                              className="mo-cap-input"
                              readOnly={readOnly}
                              value={it.max}
                              onChange={(e) =>
                                setStock((s) => ({
                                  ...s,
                                  items: s.items.map((x) => (x.key === it.key ? { ...x, max: normalizeWesternDigits(e.target.value) } : x)),
                                }))
                              }
                            />
                          </div>
                        </div>
                        {badRange && <p className="mo-cap-notice mo-cap-notice--danger" style={{ margin: 0 }}>{t('review.stock.rangeError')}</p>}
                      </div>
                    );
                  })}

                  {!readOnly && (
                    <button
                      type="button"
                      className="mo-cap__btn mo-cap__btn--secondary mo-cap__btn--sm"
                      onClick={() =>
                        setStock((s) => ({
                          ...s,
                          items: [
                            ...s.items,
                            { key: `s-${Date.now()}`, label: '', unit: t('review.stock.defaultUnit'), estimate: '', min: '', max: '', confidence: 1 },
                          ],
                        }))
                      }
                    >
                      <PlusIcon />
                      {t('review.stock.addItem')}
                    </button>
                  )}

                  <div className="mo-cap-notice" role="note" data-testid="stock-suggestion-notice">
                    <InfoCircleIcon />
                    <span>{t('review.stock.notice')}</span>
                  </div>
                </>
              )}

              {/* HANDWRITTEN FORM */}
              {detail.mode === 'handwritten' && (
                <>
                  <div className="mo-cap-grid2">
                    <div className="mo-cap-field">
                      <label className="mo-cap-field__label" htmlFor="hw-title">{t('review.handwritten.titleField')}</label>
                      <input
                        dir="auto"
                      id="hw-title"
                        type="text"
                        className="mo-cap-input"
                        readOnly={readOnly}
                        value={hw.title}
                        onChange={(e) => setHw((h) => ({ ...h, title: normalizeWesternDigits(e.target.value) }))}
                      />
                    </div>
                    <div className="mo-cap-field">
                      <label className="mo-cap-field__label" htmlFor="hw-date">{t('review.handwritten.dateField')}</label>
                      <DateInput id="hw-date" disabled={readOnly} value={hw.date || null} onChange={(v) => setHw((h) => ({ ...h, date: v ?? '' }))} />
                    </div>
                  </div>
                  <div className="mo-cap-field">
                    <label className="mo-cap-field__label" htmlFor="hw-note">{t('review.handwritten.noteText')}</label>
                    <textarea
                      dir="auto"
                      id="hw-note"
                      className="mo-cap-textarea"
                      readOnly={readOnly}
                      value={hw.noteText}
                      onChange={(e) => setHw((h) => ({ ...h, noteText: normalizeWesternDigits(e.target.value) }))}
                    />
                  </div>
                  <div>
                    <div className="mo-cap-field__head" style={{ marginBlockEnd: '8px' }}>
                      <span className="mo-cap-field__label">{t('review.handwritten.linesTitle')}</span>
                      {!readOnly && (
                        <button
                          type="button"
                          className="mo-cap__btn mo-cap__btn--secondary mo-cap__btn--sm"
                          onClick={() =>
                            setHw((h) => ({
                              ...h,
                              lines: [...h.lines, { key: `h-${Date.now()}`, text: '', qty: '', unit: '', amount: '', confidence: 1 }],
                            }))
                          }
                        >
                          <PlusIcon />
                          {t('review.handwritten.addLine')}
                        </button>
                      )}
                    </div>
                    <div className="mo-cap-lines">
                      {hw.lines.map((ln) => {
                        const low = isLowConfidence(ln.confidence);
                        return (
                          <div key={ln.key} className="mo-cap-line" data-low={low ? 'true' : undefined}>
                            <input
                              type="text"
                              dir="auto"
                      className="mo-cap-input mo-cap-line__text"
                              aria-label={t('review.handwritten.lineText')}
                              readOnly={readOnly}
                              value={ln.text}
                              onChange={(e) =>
                                setHw((h) => ({
                                  ...h,
                                  lines: h.lines.map((x) => (x.key === ln.key ? { ...x, text: normalizeWesternDigits(e.target.value) } : x)),
                                }))
                              }
                            />
                            <input
                              type="text"
                              inputMode="decimal"
                              className="mo-cap-input"
                              aria-label={t('review.handwritten.lineQty')}
                              placeholder={t('review.handwritten.lineQty')}
                              readOnly={readOnly}
                              value={ln.qty}
                              onChange={(e) =>
                                setHw((h) => ({
                                  ...h,
                                  lines: h.lines.map((x) => (x.key === ln.key ? { ...x, qty: normalizeWesternDigits(e.target.value) } : x)),
                                }))
                              }
                            />
                            <input
                              type="text"
                              className="mo-cap-input"
                              aria-label={t('review.handwritten.lineUnit')}
                              placeholder={t('review.handwritten.lineUnit')}
                              readOnly={readOnly}
                              value={ln.unit}
                              onChange={(e) =>
                                setHw((h) => ({
                                  ...h,
                                  lines: h.lines.map((x) => (x.key === ln.key ? { ...x, unit: normalizeWesternDigits(e.target.value) } : x)),
                                }))
                              }
                            />
                            <input
                              type="text"
                              inputMode="decimal"
                              className="mo-cap-input"
                              aria-label={t('review.handwritten.lineAmount')}
                              placeholder={t('review.handwritten.lineAmount')}
                              readOnly={readOnly}
                              value={ln.amount}
                              onChange={(e) =>
                                setHw((h) => ({
                                  ...h,
                                  lines: h.lines.map((x) => (x.key === ln.key ? { ...x, amount: normalizeWesternDigits(e.target.value) } : x)),
                                }))
                              }
                            />
                            <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                              {low && <LowBadge />}
                              {!readOnly && (
                                <button
                                  type="button"
                                  className="mo-cap-file__remove"
                                  aria-label={t('review.handwritten.removeLine')}
                                  onClick={() => setHw((h) => ({ ...h, lines: h.lines.filter((x) => x.key !== ln.key) }))}
                                >
                                  <XMarkIcon />
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                  <fieldset className="mo-cap-fieldset">
                    <legend className="mo-cap-fieldset__legend">{t('review.handwritten.targetLegend')}</legend>
                    <div className="mo-cap-radios">
                      <label className="mo-cap-radio" data-selected={hw.target === 'note' ? 'true' : undefined}>
                        <input
                          type="radio"
                          name="hw-target"
                          value="note"
                          disabled={readOnly}
                          checked={hw.target === 'note'}
                          onChange={() => setHw((h) => ({ ...h, target: 'note' }))}
                        />
                        <span>
                          <span className="mo-cap-radio__title">{t('review.handwritten.targetNote')}</span>
                          <span className="mo-cap-radio__sub">{t('review.handwritten.targetNoteSub')}</span>
                        </span>
                      </label>
                      <label className="mo-cap-radio" data-selected={hw.target === 'stock_suggestion' ? 'true' : undefined}>
                        <input
                          type="radio"
                          name="hw-target"
                          value="stock_suggestion"
                          disabled={readOnly}
                          checked={hw.target === 'stock_suggestion'}
                          onChange={() => setHw((h) => ({ ...h, target: 'stock_suggestion' }))}
                        />
                        <span>
                          <span className="mo-cap-radio__title">{t('review.handwritten.targetStock')}</span>
                          <span className="mo-cap-radio__sub">{t('review.handwritten.targetStockSub')}</span>
                        </span>
                      </label>
                    </div>
                  </fieldset>
                  <div className="mo-cap-notice" role="note">
                    <InfoCircleIcon />
                    <span>{t('review.handwritten.notice')}</span>
                  </div>
                </>
              )}

        {/* INVOICE PREVIEW (real extracted reading from inbox.get) */}
        {detail.mode === 'invoice' && (
          <InvoicePreview detail={detail} existingDraftHref={existingDraftHref} />
        )}

        {errorKey && (
          <div className="mo-cap-notice mo-cap-notice--danger" role="alert" data-testid="capture-review-error">
            <span>{t(errorKey as 'errors.generic')}</span>
          </div>
        )}
      </div>

      {/* Sticky unambiguous Approve / Reject bar (ONLY rendered inside ReviewForm when review === 'waiting') */}
      {!readOnly && (
        <div className="mo-cap-actionbar">
          <button
            type="button"
            className="mo-cap__btn mo-cap__btn--danger mo-cap__btn--lg"
            disabled={busy}
            onClick={() => setConfirmRejectOpen(true)}
          >
            {busy ? t('review.actions.rejecting') : t('review.actions.reject')}
          </button>
          <button
            type="button"
            className="mo-cap__btn mo-cap__btn--primary mo-cap__btn--lg"
            disabled={busy}
            onClick={() => void runApprove()}
          >
            {busy
              ? detail.mode === 'invoice'
                ? t('review.invoice.creatingDraft')
                : t('review.actions.approving')
              : detail.mode === 'invoice'
                ? t('review.invoice.createDraftBtn')
                : detail.mode === 'receipt'
                  ? t('review.receipt.approveLabel')
                  : detail.mode === 'stock_photo'
                    ? t('review.stock.approveLabel')
                    : t('review.handwritten.approveLabel')}
          </button>
        </div>
      )}

      {confirmRejectOpen && (
        <Dialog
          title={t('review.confirmReject.title')}
          onClose={() => setConfirmRejectOpen(false)}
          buttons={[
            { label: t('review.confirmReject.confirm'), destructive: true, onClick: () => void runReject() },
            { label: t('review.confirmReject.cancel'), onClick: () => setConfirmRejectOpen(false) },
          ]}
        >
          <p className="o-dialog__text">{t('review.confirmReject.body')}</p>
        </Dialog>
      )}
    </>
  );
}

function DetailPane({
  detail,
  canProcess,
  onMutated,
}: {
  detail: CaptureRow;
  canProcess: boolean;
  onMutated: (nextTab?: TabId) => void;
}) {
  const { t } = useTranslation('capture');
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();

  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const submittingRef = useRef(false);

  const isWaitingHr = isRowWaitingHr(detail);
  const isHrUnknown = detail.hrGate === 'unknown';
  const isDecided = isRowDecided(detail);
  const isReading = isRowReading(detail);
  const isWaiting = detail.review === 'waiting' && !isWaitingHr && !isDecided && !isReading;
  const existingDraftHref = draftLink(detail);
  const openable = useOpenable();
  const expenseHref = detail.linkedExpenseId ? openable(recordPath('expense', detail.linkedExpenseId)) : null;

  async function runConfirmNotHr() {
    if (submittingRef.current || !isHrUnknown) return;
    submittingRef.current = true;
    setBusy(true);
    setErrorKey(null);
    try {
      await client.callOp(inboxConfirmNotHr, { id: detail.id });
      await queryClient.invalidateQueries();
      toast.success(t('review.waitingHr.confirmedToast'));
      onMutated('to_validate');
    } catch (err) {
      setErrorKey(captureErrorKey(err));
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="mo-cap-split">
      <DocumentViewer key={detail.files?.[0]?.fileId ?? 'none'} files={detail.files ?? []} />

      <div className="mo-cap-form">
        {isWaiting && detail.full ? (
          <ReviewForm
            key={`${detail.id}:${detail.review}`}
            detail={detail}
            canProcess={canProcess}
            onMutated={onMutated}
          />
        ) : (
          <div className="mo-cap-card" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div className="mo-cap-form__head">
              <div>
                <span className="mo-cap-qitem__mode">{t(`modes.${detail.mode}.label`)}</span>
                <h2 className="mo-cap-form__title">
                  {detail.mode === 'receipt' && t('review.receipt.sectionTitle')}
                  {detail.mode === 'stock_photo' && t('review.stock.sectionTitle')}
                  {detail.mode === 'handwritten' && t('review.handwritten.sectionTitle')}
                  {detail.mode === 'invoice' && t('review.invoice.sectionTitle')}
                </h2>
              </div>
              <StatusPill item={detail} />
            </div>

            {isWaitingHr ? (
              isHrUnknown ? (
                <div className="mo-cap-notice mo-cap-notice--warn" style={{ flexDirection: 'column', gap: '12px' }}>
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px' }}>
                    <ShieldCheckIcon />
                    <div>
                      <strong>{t('review.waitingHr.title')}</strong>
                      <p style={{ margin: '4px 0 0' }}>{t('review.waitingHr.body')}</p>
                    </div>
                  </div>
                  {canProcess ? (
                    <button
                      type="button"
                      className="mo-cap__btn mo-cap__btn--primary mo-cap__btn--lg"
                      disabled={busy}
                      onClick={() => void runConfirmNotHr()}
                    >
                      {busy ? t('review.waitingHr.confirming') : t('review.waitingHr.confirmBtn')}
                    </button>
                  ) : (
                    <p style={{ margin: 0 }}>{t('review.waitingHr.submitterNote')}</p>
                  )}
                </div>
              ) : (
                <div className="mo-cap-notice" role="status" data-testid="hr-pending-state">
                  <ShieldCheckIcon />
                  <div>
                    <strong>{t('review.waitingHr.pendingTitle')}</strong>
                    <p style={{ margin: '4px 0 0' }}>{t('review.waitingHr.pendingBody')}</p>
                  </div>
                </div>
              )
            ) : !detail.full ? (
              <div className="mo-cap-notice">
                <InfoCircleIcon />
                <div>
                  <strong>{t('review.restricted.title')}</strong>
                  <p style={{ margin: '4px 0 0' }}>{t('review.restricted.body')}</p>
                </div>
              </div>
            ) : isDecided ? (
              <div
                className={`mo-cap-notice ${detail.review === 'rejected' || detail.status === 'rejected' ? 'mo-cap-notice--danger' : 'mo-cap-notice--ok'}`}
                data-testid="capture-decided-banner"
              >
                {detail.review === 'rejected' || detail.status === 'rejected' ? <XMarkIcon /> : <CheckCircleIcon />}
                <div>
                  <strong>
                    {detail.review === 'rejected' || detail.status === 'rejected'
                      ? t('review.status.rejected')
                      : detail.review === 'drafted' || detail.status === 'drafted'
                        ? t('review.actions.linkedBill')
                        : detail.target === 'expense'
                          ? t('review.actions.linkedExpense')
                          : detail.target === 'stock_suggestion'
                            ? t('review.actions.savedSuggestion')
                            : detail.target === 'note'
                              ? t('review.actions.savedNote')
                              : t('review.status.done')}
                  </strong>
                  {detail.decidedAtLocal && (
                    <div style={{ fontSize: '12px', marginBlockStart: '2px' }}>
                      {t('review.actions.decidedAt', { date: formatWesternDate(detail.decidedAtLocal) })}
                    </div>
                  )}
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBlockStart: '8px' }}>
                    {existingDraftHref && (
                      <Link to={existingDraftHref} className="mo-cap__btn mo-cap__btn--secondary mo-cap__btn--sm">
                        {t('review.invoice.openDraft')}
                      </Link>
                    )}
                    {expenseHref && (
                      <Link to={expenseHref} className="mo-cap__btn mo-cap__btn--secondary mo-cap__btn--sm">
                        {t('review.actions.openExpense')}
                      </Link>
                    )}
                    {detail.mode === 'invoice' && (
                      <Link to={inboxItemLink(detail.id)} className="mo-cap__btn mo-cap__btn--secondary mo-cap__btn--sm">
                        {t('review.actions.openInbox')}
                      </Link>
                    )}
                  </div>
                </div>
              </div>
            ) : isReading ? (
              <div className="mo-cap-notice" role="status" data-testid="capture-reading-state">
                <InfoCircleIcon />
                <div>
                  <strong>{t('review.reading.title')}</strong>
                  <p style={{ margin: '4px 0 0' }}>{t('review.reading.body')}</p>
                </div>
              </div>
            ) : (
              <div className="mo-cap-notice" role="status" data-testid="capture-not-read-state">
                <InfoCircleIcon />
                <div>
                  <strong>{t('review.notRead.title')}</strong>
                  <p style={{ margin: '4px 0 0' }}>{t('review.notRead.body')}</p>
                  <div style={{ marginBlockStart: '8px' }}>
                    <Link to={inboxItemLink(detail.id)} className="mo-cap__btn mo-cap__btn--secondary mo-cap__btn--sm">
                      {t('review.actions.openInbox')}
                    </Link>
                  </div>
                </div>
              </div>
            )}

            {errorKey && (
              <div className="mo-cap-notice mo-cap-notice--danger" role="alert" data-testid="capture-review-error">
                <span>{t(errorKey as 'errors.generic')}</span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function modeLabelKey(mode: CaptureMode) {
  return `modes.${mode}.label` as const;
}

function tabCountLabel(rows: readonly CaptureRow[] | undefined): string {
  if (!rows) return '0';
  return rows.length >= COUNT_LIMIT ? `${COUNT_LIMIT - 1}+` : String(rows.length);
}

export function ReviewPage() {
  const { t } = useTranslation('capture');
  const granted = usePermissions();
  const canProcess = granted.has('inbox.process');
  const [params, setParams] = useSearchParams();
  const rawTab = params.get('tab');
  const tab: TabId = TABS.includes(rawTab as TabId) ? (rawTab as TabId) : 'to_validate';
  const selectedParam = params.get('item');

  const toValidateQuery = useOp(captureList, { filter: 'to_validate', limit: COUNT_LIMIT, offset: 0 });
  const waitingHrQuery = useOp(captureList, { filter: 'waiting_hr', limit: COUNT_LIMIT, offset: 0 });
  const doneQuery = useOp(captureList, { filter: 'done', limit: COUNT_LIMIT, offset: 0 });

  const listQuery = tab === 'to_validate' ? toValidateQuery : tab === 'waiting_hr' ? waitingHrQuery : doneQuery;
  const items = listQuery.data ?? [];

  const activeId = items.some((it) => it.id === selectedParam) ? selectedParam : (items[0]?.id ?? null);
  const detailQuery = useOp(captureGet, { id: activeId ?? '00000000-0000-4000-8000-000000000000' }, { enabled: Boolean(activeId) });

  /** `item` = keep this document open in the next tab (the one just approved or rejected), else its first one. */
  function selectTab(next: TabId, item: string | null = null) {
    const q = new URLSearchParams(params);
    q.set('tab', next);
    if (item) q.set('item', item);
    else q.delete('item');
    setParams(q, { replace: true });
  }

  function selectItem(id: string) {
    const q = new URLSearchParams(params);
    q.set('tab', tab);
    q.set('item', id);
    setParams(q, { replace: true });
  }

  const countOf = (id: TabId) =>
    id === 'to_validate'
      ? tabCountLabel(toValidateQuery.data)
      : id === 'waiting_hr'
        ? tabCountLabel(waitingHrQuery.data)
        : tabCountLabel(doneQuery.data);

  return (
    <section className="mo-cap" aria-labelledby="cap-review-title">
      <div className="mo-cap__header">
        <div className="mo-cap__header-start">
          <PageTitle id="cap-review-title">{t('review.title')}</PageTitle>
          <p className="mo-cap__subtitle">{t('review.subtitle')}</p>
        </div>
        {/* outline: the solid button belongs to the document being checked, or to the empty box */}
        <Link to="/a/capture/capturer" className="mo-cap__btn mo-cap__btn--secondary">
          <PlusIcon />
          {t('review.newCapture')}
        </Link>
      </div>

      <div className="mo-cap-tabs" role="tablist" aria-label={t('review.tabsLabel')}>
        {TABS.map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            className="mo-cap-tab"
            aria-selected={tab === id}
            data-tab={id}
            onClick={() => selectTab(id)}
          >
            <span>{t(`review.tabs.${id}`)}</span>
            <span className="mo-cap-tab__count">{countOf(id)}</span>
          </button>
        ))}
      </div>

      {listQuery.isPending ? (
        <Loading rows={4} />
      ) : listQuery.isError ? (
        <ErrorState error={listQuery.error} onRetry={() => void listQuery.refetch()} />
      ) : items.length === 0 ? (
        <div className="mo-cap-empty" role="status">
          <h2 className="mo-cap-empty__title">{t(`review.empty.${tab}.title`)}</h2>
          <p className="mo-cap-empty__body">{t(`review.empty.${tab}.body`)}</p>
          <Link to="/a/capture/capturer" className="mo-cap__btn mo-cap__btn--primary">
            {t('review.newCapture')}
          </Link>
        </div>
      ) : (
        <div className="mo-cap-workspace">
          <nav className="mo-cap-queue" aria-label={t('review.queueTitle', { count: items.length })}>
            {items.map((it) => (
              <button
                key={it.id}
                type="button"
                className="mo-cap-qitem"
                aria-current={it.id === activeId ? 'true' : undefined}
                data-item-id={it.id}
                onClick={() => selectItem(it.id)}
              >
                <div className="mo-cap-qitem__top">
                  <span className="mo-cap-qitem__mode">{t(modeLabelKey(it.mode))}</span>
                  {(it.lowCount ?? 0) > 0 && it.hrGate === 'clear' && !isRowDecided(it) && (
                    <LowBadge />
                  )}
                </div>
                <span className="mo-cap-qitem__title">{rowTitle(it) || t(modeLabelKey(it.mode))}</span>
                <div className="mo-cap-qitem__meta">
                  <span>{formatWesternDate(it.receivedAtLocal)}</span>
                  <StatusPill item={it} />
                </div>
              </button>
            ))}
          </nav>

          {detailQuery.isPending ? (
            <Loading rows={6} />
          ) : detailQuery.isError ? (
            <ErrorState error={detailQuery.error} onRetry={() => void detailQuery.refetch()} />
          ) : detailQuery.data ? (
            <DetailPane
              key={detailQuery.data.id}
              detail={detailQuery.data}
              canProcess={canProcess}
              onMutated={(nextTab) => {
                if (nextTab && nextTab !== tab) {
                  selectTab(nextTab, activeId);
                } else {
                  void toValidateQuery.refetch();
                  void waitingHrQuery.refetch();
                  void doneQuery.refetch();
                  void detailQuery.refetch();
                }
              }}
            />
          ) : null}
        </div>
      )}
    </section>
  );
}
