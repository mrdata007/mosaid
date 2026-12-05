// Calculateur — the two PDFs of a calculation (phase 2b), as buttons:
//   « Annexe du devis (PDF) »   the customer-safe annex of the quote (POST /v1/calc/:id/annex): the quote's own lines under
//                               their groups and sections. Needs sales.view. The server also files it with the quote
//                               (it shows under the quote's Documents), so the person can send it with the quote.
//   « Fiche interne (PDF) »     the owner's calculation sheet (POST /v1/calc/:id/sheet): costs, margins, indicators.
//                               calc.price only; answered and never stored, never attached to the quote.
// Both answer the PDF itself ({ fileName, pdfBase64 }); the browser saves it. The language is the screen's (FR / AR).
import { CalcAnnexAnswer, CalcPdfAnswer } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { request } from '../../api/client';
import { ApiFailure } from '../../api/errors';
import { useSession } from '../../auth/session';
import { usePermissions } from '../../shell/context';

type Kind = 'annex' | 'sheet';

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

/** One button: asks the server for the PDF in the screen's language and saves it. */
export function CalcPdfButton({ estimateId, kind, className = 'o-btn' }: { estimateId: string; kind: Kind; className?: string }) {
  const { t, i18n } = useTranslation('calc');
  const session = useSession();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const lang = i18n.language === 'ar' ? 'ar' : 'fr';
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
                ? await request(() => session.transport.post(`/v1/calc/${estimateId}/annex`, { lang }), CalcAnnexAnswer, false)
                : await request(() => session.transport.post(`/v1/calc/${estimateId}/sheet`, { lang }), CalcPdfAnswer, false);
            saveCalcPdf(answer);
            if (kind === 'annex' && 'filed' in answer && answer.filed) setNote(t('pdf.filed'));
          } catch (e) {
            setNote(t(e instanceof ApiFailure && e.code === 'forbidden_role' ? 'pdf.denied' : 'pdf.failed'));
          } finally {
            setBusy(false);
          }
        }}
      >
        {t(kind === 'annex' ? 'pdf.annex' : 'pdf.sheet')}
      </button>
      {note && (
        <span role="status" className="o-calc-note">
          {note}
        </span>
      )}
    </>
  );
}

/**
 * The calculator's PDF actions: the annex once the quote exists (sales.view), the internal sheet for calc.price holders.
 * Nothing is drawn for anyone else (a métreur sees neither: no price for him).
 */
export function CalcPdfActions({ estimateId, hasQuote, canPrice }: { estimateId: string; hasQuote: boolean; canPrice: boolean }) {
  const perms = usePermissions();
  const annex = hasQuote && perms.has('sales.view');
  if (!annex && !canPrice) return null;
  return (
    <p className="o-calc-pdf">
      {annex && <CalcPdfButton estimateId={estimateId} kind="annex" />}
      {canPrice && <CalcPdfButton estimateId={estimateId} kind="sheet" />}
    </p>
  );
}
