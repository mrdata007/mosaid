// "À valider" review screen for Mosaid Capture (Section 4 & 4.1).
// Tabs: À valider | En attente RH | Traités.
// Split pane on desktop (>= 960px), stacked top-photo / bottom-form on mobile (390x844).
import { inboxConfirmNotHr, inboxCreateDraft } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { apiBase } from '../../api/transport';
import { Dialog } from '../../views/dialog/Dialog';
import { ErrorState, Loading, useToast } from '../../views/states/states';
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
  normalizeWesternDigits,
  parseDhToCentimes,
  parseNonNegInt,
} from './logic';
import {
  captureApprove,
  captureGet,
  captureList,
  captureReject,
  type CaptureDetail,
  type CaptureMode,
} from './ops';

type TabId = 'to_validate' | 'waiting_hr' | 'done';
const TABS: readonly TabId[] = ['to_validate', 'waiting_hr', 'done'];

function fileUrl(fileId: string): string {
  return `${apiBase()}/v1/files/${encodeURIComponent(fileId)}`;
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

function StatusPill({ item }: { item: { status: string; hrGate: string; resultStatus?: string | null } }) {
  const { t } = useTranslation('capture');
  if (item.hrGate === 'unknown' || item.hrGate === 'pending') {
    return <span className="mo-cap-pill mo-cap-pill--warn">{t('review.status.waiting_hr')}</span>;
  }
  if (item.resultStatus === 'approved') {
    return <span className="mo-cap-pill mo-cap-pill--ok">{t('review.status.approved')}</span>;
  }
  if (item.resultStatus === 'rejected' || item.status === 'rejected') {
    return <span className="mo-cap-pill mo-cap-pill--danger">{t('review.status.rejected')}</span>;
  }
  if (item.status === 'reading') {
    return <span className="mo-cap-pill mo-cap-pill--info">{t('review.status.reading')}</span>;
  }
  if (item.status === 'done') {
    return <span className="mo-cap-pill mo-cap-pill--ok">{t('review.status.done')}</span>;
  }
  return <span className="mo-cap-pill mo-cap-pill--info">{t('review.status.needs_check')}</span>;
}

function DocumentViewer({ files }: { files: CaptureDetail['files'] }) {
  const { t } = useTranslation('capture');
  const [pageIdx, setPageIdx] = useState(0);
  const [zoom, setZoom] = useState(100);
  const [broken, setBroken] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setPageIdx(0);
    setZoom(100);
  }, [files[0]?.fileId]);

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
              <span className="mo-cap-viewer__zoom">{zoom}%</span>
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
                disabled={pageIdx <= 0}
                onClick={() => setPageIdx((i) => Math.max(0, i - 1))}
              >
                ‹
              </button>
              <span className="mo-cap-viewer__zoom">
                {t('review.viewer.page', { n: pageIdx + 1, total: files.length })}
              </span>
              <button
                type="button"
                className="mo-cap__btn mo-cap__btn--secondary mo-cap__btn--sm"
                disabled={pageIdx >= files.length - 1}
                onClick={() => setPageIdx((i) => Math.min(files.length - 1, i + 1))}
              >
                ›
              </button>
            </>
          )}
        </div>
      </div>
      <div className="mo-cap-viewer__stage">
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

// ---- Editable Receipt Form ----
interface ReceiptDraft {
  merchantName: string;
  date: string;
  ht: string;
  vat: string;
  ttc: string;
  ice: string;
  categoryHint: string;
  note: string;
}

function initReceiptDraft(detail: CaptureDetail): ReceiptDraft {
  const src = (detail.result?.approved ?? detail.result?.reading ?? {}) as Record<string, unknown>;
  const str = (k: string) => normalizeWesternDigits(typeof src[k] === 'string' ? (src[k] as string) : '');
  const cent = (k: string) => (typeof src[k] === 'number' && Number.isSafeInteger(src[k]) ? centimesToEditable(src[k] as number) : '0,00');
  return {
    merchantName: str('merchantName'),
    date: str('date'),
    ht: cent('htCentimes'),
    vat: cent('vatCentimes'),
    ttc: cent('ttcCentimes'),
    ice: str('ice'),
    categoryHint: str('categoryHint'),
    note: detail.note ?? '',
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

function initStockDraft(detail: CaptureDetail): { locationHint: string; items: StockItemDraft[] } {
  const src = (detail.result?.approved ?? detail.result?.reading ?? {}) as Record<string, unknown>;
  const rawItems = Array.isArray(src.items) ? src.items : [];
  return {
    locationHint: typeof src.locationHint === 'string' ? normalizeWesternDigits(src.locationHint) : '',
    items: rawItems.map((raw, idx) => {
      const it = (raw ?? {}) as Record<string, unknown>;
      return {
        key: `s-${idx}`,
        label: typeof it.label === 'string' ? normalizeWesternDigits(it.label) : '',
        unit: typeof it.unit === 'string' ? normalizeWesternDigits(it.unit) : '',
        estimate: String(typeof it.estimate === 'number' ? it.estimate : 0),
        min: String(typeof it.min === 'number' ? it.min : 0),
        max: String(typeof it.max === 'number' ? it.max : 0),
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
  confidence: number;
}

function initHandwrittenDraft(detail: CaptureDetail): {
  title: string;
  date: string;
  noteText: string;
  target: 'note' | 'stock_suggestion';
  lines: HandwrittenLineDraft[];
} {
  const src = (detail.result?.approved ?? detail.result?.reading ?? {}) as Record<string, unknown>;
  const rawLines = Array.isArray(src.lines) ? src.lines : [];
  const defaultTarget =
    detail.result?.target === 'stock_suggestion' || src.suggestedTarget === 'stock_suggestion'
      ? 'stock_suggestion'
      : 'note';
  return {
    title: typeof src.title === 'string' ? normalizeWesternDigits(src.title) : '',
    date: typeof src.date === 'string' ? normalizeWesternDigits(src.date) : '',
    noteText: typeof src.noteText === 'string' ? normalizeWesternDigits(src.noteText) : '',
    target: defaultTarget,
    lines: rawLines.map((raw, idx) => {
      const ln = (raw ?? {}) as Record<string, unknown>;
      return {
        key: `h-${idx}`,
        text: typeof ln.text === 'string' ? normalizeWesternDigits(ln.text) : '',
        qty: ln.qty !== null && ln.qty !== undefined ? normalizeWesternDigits(String(ln.qty)) : '',
        unit: typeof ln.unit === 'string' ? normalizeWesternDigits(ln.unit) : '',
        confidence: typeof ln.confidence === 'number' ? ln.confidence : 1,
      };
    }),
  };
}

function confidenceMap(detail: CaptureDetail): Record<string, number> {
  const r = detail.result?.reading ?? detail.invoiceReading ?? {};
  const raw = (r as Record<string, unknown>).confidence;
  if (!raw || typeof raw !== 'object') return {};
  return raw as Record<string, number>;
}

function DetailPane({ detail, onMutated }: { detail: CaptureDetail; onMutated: (nextTab?: TabId) => void }) {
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

  // Reset drafts only when switching to a different capture item (preserve edits across error retries!)
  useEffect(() => {
    setReceipt(initReceiptDraft(detail));
    setStock(initStockDraft(detail));
    setHw(initHandwrittenDraft(detail));
    setErrorKey(null);
    approveEventRef.current = crypto.randomUUID();
  }, [detail.id]);

  const conf = confidenceMap(detail);
  const isWaitingHr = detail.hrGate === 'unknown' || detail.hrGate === 'pending';
  const isDecided = detail.result?.status === 'approved' || detail.result?.status === 'rejected' || detail.status === 'done' || detail.status === 'rejected';
  const readOnly = isDecided || !detail.canProcess;
  const lowCount = detail.result?.lowCount ?? Object.values(conf).filter((c) => isLowConfidence(c)).length;

  async function runConfirmNotHr() {
    if (submittingRef.current) return;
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
    let fields: Record<string, unknown>;

    if (detail.mode === 'receipt') {
      const htCentimes = parseDhToCentimes(receipt.ht);
      const vatCentimes = parseDhToCentimes(receipt.vat);
      const ttcCentimes = parseDhToCentimes(receipt.ttc);
      if (htCentimes === null || vatCentimes === null || ttcCentimes === null || ttcCentimes <= 0) {
        setErrorKey('errors.invalidAmount');
        return;
      }
      target = 'expense';
      const existingCurrency = (detail.result?.reading as Record<string, unknown> | undefined)?.currency;
      fields = {
        merchantName: normalizeWesternDigits(receipt.merchantName).trim(),
        date: normalizeWesternDigits(receipt.date).trim() || null,
        ...(typeof existingCurrency === 'string' ? { currency: existingCurrency } : {}),
        htCentimes,
        vatCentimes,
        ttcCentimes,
        ice: normalizeWesternDigits(receipt.ice).trim() || null,
        categoryHint: receipt.categoryHint.trim() || null,
        note: receipt.note.trim() || null,
      };
    } else if (detail.mode === 'stock_photo') {
      const parsedItems = [];
      for (const it of stock.items) {
        const min = parseNonNegInt(it.min);
        const estimate = parseNonNegInt(it.estimate);
        const max = parseNonNegInt(it.max);
        if (min === null || estimate === null || max === null || !isValidStockRange(min, estimate, max)) {
          setErrorKey('errors.invalidRange');
          return;
        }
        parsedItems.push({
          label: normalizeWesternDigits(it.label).trim(),
          unit: normalizeWesternDigits(it.unit).trim() || null,
          estimate,
          min,
          max,
        });
      }
      target = 'stock_suggestion';
      fields = {
        locationHint: normalizeWesternDigits(stock.locationHint).trim() || null,
        items: parsedItems,
        disclaimerCode: 'visual_estimate_only',
      };
    } else {
      target = hw.target;
      fields = {
        title: normalizeWesternDigits(hw.title).trim() || null,
        date: normalizeWesternDigits(hw.date).trim() || null,
        noteText: normalizeWesternDigits(hw.noteText),
        lines: hw.lines.map((ln) => ({
          text: normalizeWesternDigits(ln.text).trim(),
          qty: ln.qty.trim() === '' ? null : Number(normalizeWesternDigits(ln.qty).replace(',', '.')),
          unit: normalizeWesternDigits(ln.unit).trim() || null,
        })),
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
    <div className="mo-cap-split">
      <DocumentViewer files={detail.files} />

      <div className="mo-cap-form">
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
              <StatusPill item={{ status: detail.status, hrGate: detail.hrGate, resultStatus: detail.result?.status }} />
              {!isWaitingHr && lowCount > 0 && !isDecided && (
                <span className="mo-cap-low-pill">
                  <AlertTriangleIcon />
                  {t('review.lowConfidenceSummary', { count: lowCount })}
                </span>
              )}
            </div>
          </div>

          {/* Waiting for RH confirmation */}
          {isWaitingHr ? (
            <div className="mo-cap-notice mo-cap-notice--warn" style={{ flexDirection: 'column', gap: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px' }}>
                <ShieldCheckIcon />
                <div>
                  <strong>{t('review.waitingHr.title')}</strong>
                  <p style={{ margin: '4px 0 0' }}>{t('review.waitingHr.body')}</p>
                </div>
              </div>
              {detail.canProcess ? (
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
          ) : !detail.visible ? (
            <div className="mo-cap-notice">
              <InfoCircleIcon />
              <div>
                <strong>{t('review.restricted.title')}</strong>
                <p style={{ margin: '4px 0 0' }}>{t('review.restricted.body')}</p>
              </div>
            </div>
          ) : (
            <>
              {/* Decided confirmation strip */}
              {isDecided && (
                <div className={`mo-cap-notice ${detail.result?.status === 'rejected' || detail.status === 'rejected' ? 'mo-cap-notice--danger' : 'mo-cap-notice--ok'}`}>
                  <CheckCircleIcon />
                  <div>
                    <strong>
                      {detail.result?.status === 'rejected' || detail.status === 'rejected'
                        ? t('review.status.rejected')
                        : detail.result?.target === 'expense'
                          ? t('review.actions.linkedExpense')
                          : detail.result?.target === 'stock_suggestion'
                            ? t('review.actions.savedSuggestion')
                            : detail.result?.target === 'note'
                              ? t('review.actions.savedNote')
                              : t('review.actions.linkedBill')}
                    </strong>
                    {detail.result?.decidedAt && (
                      <div style={{ fontSize: '12px', marginBlockStart: '2px' }}>
                        {t('review.actions.decidedAt', { date: formatWesternDate(detail.result.decidedAt) })}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* RECEIPT FORM */}
              {detail.mode === 'receipt' && (
                <>
                  <div className="mo-cap-field" data-low={isLowConfidence(conf.merchantName) ? 'true' : undefined}>
                    <div className="mo-cap-field__head">
                      <label className="mo-cap-field__label" htmlFor="cap-merchant">{t('review.receipt.merchant')}</label>
                      {isLowConfidence(conf.merchantName) && <LowBadge />}
                    </div>
                    <input
                      id="cap-merchant"
                      type="text"
                      className="mo-cap-input"
                      readOnly={readOnly}
                      value={receipt.merchantName}
                      onChange={(e) => setReceipt((r) => ({ ...r, merchantName: normalizeWesternDigits(e.target.value) }))}
                    />
                  </div>
                  <div className="mo-cap-grid2">
                    <div className="mo-cap-field" data-low={isLowConfidence(conf.date) ? 'true' : undefined}>
                      <div className="mo-cap-field__head">
                        <label className="mo-cap-field__label" htmlFor="cap-date">{t('review.receipt.date')}</label>
                        {isLowConfidence(conf.date) && <LowBadge />}
                      </div>
                      <input
                        id="cap-date"
                        type="date"
                        className="mo-cap-input"
                        readOnly={readOnly}
                        value={receipt.date}
                        onChange={(e) => setReceipt((r) => ({ ...r, date: e.target.value }))}
                      />
                    </div>
                    <div className="mo-cap-field" data-low={isLowConfidence(conf.ice) ? 'true' : undefined}>
                      <div className="mo-cap-field__head">
                        <label className="mo-cap-field__label" htmlFor="cap-ice">{t('review.receipt.ice')}</label>
                        {isLowConfidence(conf.ice) && <LowBadge />}
                      </div>
                      <input
                        id="cap-ice"
                        type="text"
                        inputMode="numeric"
                        maxLength={15}
                        className="mo-cap-input"
                        readOnly={readOnly}
                        value={receipt.ice}
                        onChange={(e) => setReceipt((r) => ({ ...r, ice: normalizeWesternDigits(e.target.value) }))}
                      />
                    </div>
                  </div>
                  <div className="mo-cap-grid3">
                    <div className="mo-cap-field" data-low={isLowConfidence(conf.htCentimes) ? 'true' : undefined}>
                      <div className="mo-cap-field__head">
                        <label className="mo-cap-field__label" htmlFor="cap-ht">{t('review.receipt.ht')}</label>
                        {isLowConfidence(conf.htCentimes) && <LowBadge />}
                      </div>
                      <input
                        id="cap-ht"
                        type="text"
                        inputMode="decimal"
                        className="mo-cap-input"
                        readOnly={readOnly}
                        value={receipt.ht}
                        onChange={(e) => setReceipt((r) => ({ ...r, ht: normalizeWesternDigits(e.target.value) }))}
                      />
                    </div>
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
                  <div className="mo-cap-field">
                    <label className="mo-cap-field__label" htmlFor="cap-cat">{t('review.receipt.category')}</label>
                    <input
                      id="cap-cat"
                      type="text"
                      className="mo-cap-input"
                      readOnly={readOnly}
                      value={receipt.categoryHint}
                      onChange={(e) => setReceipt((r) => ({ ...r, categoryHint: e.target.value }))}
                    />
                  </div>
                  <div className="mo-cap-field">
                    <label className="mo-cap-field__label" htmlFor="cap-rnote">{t('review.receipt.note')}</label>
                    <textarea
                      id="cap-rnote"
                      className="mo-cap-textarea"
                      readOnly={readOnly}
                      value={receipt.note}
                      onChange={(e) => setReceipt((r) => ({ ...r, note: e.target.value }))}
                    />
                  </div>
                  <div className="mo-cap-notice" role="note">
                    <InfoCircleIcon />
                    <span>{t('review.receipt.notice')}</span>
                  </div>
                </>
              )}

              {/* STOCK PHOTO FORM */}
              {detail.mode === 'stock_photo' && (
                <>
                  <div className="mo-cap-field">
                    <label className="mo-cap-field__label" htmlFor="cap-location">{t('review.stock.location')}</label>
                    <input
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
                    const badRange = !isValidStockRange(min, est, max);
                    const unit = it.unit.trim() || t('review.stock.defaultUnit');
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
                            { key: `s-${Date.now()}`, label: '', unit: t('review.stock.defaultUnit'), estimate: '0', min: '0', max: '0', confidence: 1 },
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
                      <input
                        id="hw-date"
                        type="date"
                        className="mo-cap-input"
                        readOnly={readOnly}
                        value={hw.date}
                        onChange={(e) => setHw((h) => ({ ...h, date: e.target.value }))}
                      />
                    </div>
                  </div>
                  <div className="mo-cap-field">
                    <label className="mo-cap-field__label" htmlFor="hw-note">{t('review.handwritten.noteText')}</label>
                    <textarea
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
                              lines: [...h.lines, { key: `h-${Date.now()}`, text: '', qty: '', unit: '', confidence: 1 }],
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

              {/* INVOICE PREVIEW (reuses draft supplier bill flow) */}
              {detail.mode === 'invoice' && (
                <>
                  <dl className="mo-cap-kv">
                    <div>
                      <dt>{t('review.invoice.supplier')}</dt>
                      <dd>{detail.invoiceReading?.supplierName ?? '—'}</dd>
                    </div>
                    <div>
                      <dt>{t('review.invoice.number')}</dt>
                      <dd>{detail.invoiceReading?.number ? normalizeWesternDigits(detail.invoiceReading.number) : '—'}</dd>
                    </div>
                    <div>
                      <dt>{t('review.invoice.date')}</dt>
                      <dd>{formatWesternDate(detail.invoiceReading?.date) || '—'}</dd>
                    </div>
                    <div>
                      <dt>{t('review.invoice.ice')}</dt>
                      <dd>{detail.invoiceReading?.ice ? normalizeWesternDigits(detail.invoiceReading.ice) : '—'}</dd>
                    </div>
                    <div>
                      <dt>{t('review.invoice.ht')}</dt>
                      <dd>{detail.invoiceReading?.htCentimes != null ? formatCaptureMoney(detail.invoiceReading.htCentimes) : '—'}</dd>
                    </div>
                    <div>
                      <dt>{t('review.invoice.vat')}</dt>
                      <dd>{detail.invoiceReading?.vatCentimes != null ? formatCaptureMoney(detail.invoiceReading.vatCentimes) : '—'}</dd>
                    </div>
                    <div style={{ gridColumn: '1 / -1' }}>
                      <dt>{t('review.invoice.ttc')}</dt>
                      <dd style={{ fontSize: '20px' }}>
                        {detail.invoiceReading?.ttcCentimes != null ? formatCaptureMoney(detail.invoiceReading.ttcCentimes) : '—'}
                      </dd>
                    </div>
                  </dl>
                  <div className="mo-cap-notice" role="note">
                    <InfoCircleIcon />
                    <span>{t('review.invoice.notice')}</span>
                  </div>
                  {detail.linkedBillId && (
                    <Link to={`/a/comptabilite/factures-fournisseurs/${encodeURIComponent(detail.linkedBillId)}`} className="mo-cap__btn mo-cap__btn--secondary">
                      {t('review.invoice.openDraft')}
                    </Link>
                  )}
                </>
              )}

              {errorKey && (
                <div className="mo-cap-notice mo-cap-notice--danger" role="alert" data-testid="capture-review-error">
                  <span>{t(errorKey as 'errors.generic')}</span>
                </div>
              )}
            </>
          )}
        </div>

        {/* Sticky unambiguous Approve / Reject bar */}
        {!isWaitingHr && detail.visible && !readOnly && (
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
      </div>

      {confirmRejectOpen && (
        <Dialog
          title={t('review.confirmReject.title')}
          onClose={() => setConfirmRejectOpen(false)}
          buttons={[
            { label: t('review.confirmReject.confirm'), primary: true, onClick: () => void runReject() },
            { label: t('review.confirmReject.cancel'), onClick: () => setConfirmRejectOpen(false) },
          ]}
        >
          <p className="o-dialog__text">{t('review.confirmReject.body')}</p>
        </Dialog>
      )}
    </div>
  );
}

function modeLabelKey(mode: CaptureMode) {
  return `modes.${mode}.label` as const;
}

export function ReviewPage() {
  const { t } = useTranslation('capture');
  const [params, setParams] = useSearchParams();
  const rawTab = params.get('tab');
  const tab: TabId = TABS.includes(rawTab as TabId) ? (rawTab as TabId) : 'to_validate';
  const selectedParam = params.get('item');

  const listQuery = useOp(captureList, { filter: tab, limit: 50, offset: 0 });
  const items = listQuery.data?.items ?? [];
  const counts = listQuery.data?.counts ?? { toValidate: 0, waitingHr: 0, done: 0 };

  const activeId = items.some((it) => it.id === selectedParam) ? selectedParam : (items[0]?.id ?? null);
  const detailQuery = useOp(captureGet, { id: activeId ?? '00000000-0000-4000-8000-000000000000' }, { enabled: Boolean(activeId) });

  function selectTab(next: TabId) {
    const q = new URLSearchParams(params);
    q.set('tab', next);
    q.delete('item');
    setParams(q, { replace: true });
  }

  function selectItem(id: string) {
    const q = new URLSearchParams(params);
    q.set('tab', tab);
    q.set('item', id);
    setParams(q, { replace: true });
  }

  const countOf = (id: TabId) =>
    id === 'to_validate' ? counts.toValidate : id === 'waiting_hr' ? counts.waitingHr : counts.done;

  return (
    <section className="mo-cap" aria-labelledby="cap-review-title">
      <div className="mo-cap__header">
        <div className="mo-cap__header-start">
          <h1 className="mo-cap__title" id="cap-review-title">{t('review.title')}</h1>
          <p className="mo-cap__subtitle">{t('review.subtitle')}</p>
        </div>
        <Link to="/a/capture/capturer" className="mo-cap__btn mo-cap__btn--primary">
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
                  {it.lowCount > 0 && it.hrGate === 'clear' && it.resultStatus !== 'approved' && it.resultStatus !== 'rejected' && (
                    <LowBadge />
                  )}
                </div>
                <span className="mo-cap-qitem__title">{it.title || it.note || t(modeLabelKey(it.mode))}</span>
                <div className="mo-cap-qitem__meta">
                  <span>{formatWesternDate(it.createdAt)}</span>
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
              onMutated={(nextTab) => {
                if (nextTab && nextTab !== tab) {
                  selectTab(nextTab);
                } else {
                  void listQuery.refetch();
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
