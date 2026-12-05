// Calculateur — one PDF button (phase 2b), shared by the calculator and the Ventes quote form. It reads no translation
// catalogue itself: the caller gives the words (the Ventes form reads only its own catalogue, i18n/lazy-ns.test.ts).
//   kind 'annex'  POST /v1/calc/:id/annex  the customer-safe annex of the quote (sales.view). No language: the quote's
//                 document language, the one the server files with the quote; annexLang asks the other one on demand
//                 (answered, never stored).
//   kind 'sheet'  POST /v1/calc/:id/sheet  the owner's internal sheet (calc.price): answered, never stored.
// Both answer the PDF itself ({ fileName, pdfBase64 }); the browser saves it.
import { CalcAnnexAnswer, CalcPdfAnswer } from '@erp/contract';
import { useState } from 'react';
import { request } from '../../api/client';
import { ApiFailure } from '../../api/errors';
import { useSession } from '../../auth/session';

export type CalcPdfKind = 'annex' | 'sheet';
export interface CalcPdfLabels {
  text: string;
  filed: string;
  denied: string;
  failed: string;
}

/** Saves the PDF the server sent. A download is not a popup. */
export function saveCalcPdf(answer: { fileName: string; pdfBase64: string }): void {
  const raw = atob(answer.pdfBase64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = answer.fileName;
  a.rel = 'noopener';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function CalcPdfButton({
  estimateId,
  kind,
  labels,
  annexLang,
  sheetLang = 'fr',
  className = 'o-btn',
}: {
  estimateId: string;
  kind: CalcPdfKind;
  labels: CalcPdfLabels;
  /** Annex only: a language asked for. Absent = the quote's document language (the one filed with the quote). */
  annexLang?: 'fr' | 'ar';
  /** Sheet only: the screen's language. */
  sheetLang?: 'fr' | 'ar';
  className?: string;
}) {
  const session = useSession();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  return (
    <>
      <button
        type="button"
        className={className}
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setNote(null);
          try {
            const answer =
              kind === 'annex'
                ? await request(() => session.transport.post(`/v1/calc/${estimateId}/annex`, annexLang ? { lang: annexLang } : {}), CalcAnnexAnswer, false)
                : await request(() => session.transport.post(`/v1/calc/${estimateId}/sheet`, { lang: sheetLang }), CalcPdfAnswer, false);
            saveCalcPdf(answer);
            if (kind === 'annex' && 'filed' in answer && answer.filed) setNote(labels.filed);
          } catch (e) {
            setNote(e instanceof ApiFailure && e.code === 'forbidden_role' ? labels.denied : labels.failed);
          } finally {
            setBusy(false);
          }
        }}
      >
        {labels.text}
      </button>
      {note && (
        <span role="status" className="o-calc-note">
          {note}
        </span>
      )}
    </>
  );
}
