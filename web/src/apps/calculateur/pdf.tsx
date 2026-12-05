// Calculateur — the PDF actions of a calculation (phase 2b), in the calculator:
//   « Annexe du devis (PDF) »   the customer-safe annex of the quote, in the quote's document language (the customer's
//                               preferred language); two small links give it in FR or AR on demand, not stored. Needs
//                               sales.view and a quote. The server also files the annex with the quote (it shows under the
//                               quote's Documents), so the person can send it with the quote.
//   « Fiche interne (PDF) »     the owner's calculation sheet: costs, margins, indicators. calc.price only; answered and
//                               never stored, never attached to the quote.
// The button itself is pdf-button.tsx (shared with the Ventes quote form, which has its own words).
import { useTranslation } from 'react-i18next';
import { usePermissions } from '../../shell/context';
import { CalcPdfButton, type CalcPdfLabels } from './pdf-button';

/**
 * The calculator's PDF actions: the annex once the quote exists (sales.view), the internal sheet for calc.price holders.
 * Nothing is drawn for anyone else (a métreur sees neither: no price for him).
 */
export function CalcPdfActions({ estimateId, hasQuote, canPrice }: { estimateId: string; hasQuote: boolean; canPrice: boolean }) {
  const { t, i18n } = useTranslation('calc');
  const perms = usePermissions();
  const annex = hasQuote && perms.has('sales.view');
  if (!annex && !canPrice) return null;
  const words = (key: 'pdf.annex' | 'pdf.annexFr' | 'pdf.annexAr' | 'pdf.sheet'): CalcPdfLabels => ({ text: t(key), filed: t('pdf.filed'), denied: t('pdf.denied'), failed: t('pdf.failed') });
  return (
    <p className="o-calc-pdf">
      {annex && <CalcPdfButton estimateId={estimateId} kind="annex" labels={words('pdf.annex')} />}
      {annex && <CalcPdfButton estimateId={estimateId} kind="annex" annexLang="fr" labels={words('pdf.annexFr')} className="o-btn o-btn--link" />}
      {annex && <CalcPdfButton estimateId={estimateId} kind="annex" annexLang="ar" labels={words('pdf.annexAr')} className="o-btn o-btn--link" />}
      {canPrice && <CalcPdfButton estimateId={estimateId} kind="sheet" sheetLang={i18n.language === 'ar' ? 'ar' : 'fr'} labels={words('pdf.sheet')} />}
    </p>
  );
}
