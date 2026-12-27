// Ventes ↔ Calculateur de devis (architecture 9.2 Ventes row, Ali 2026-12-05), on the quote form for people with calc.use:
//   new quote          « Calculer avec le Calculateur de devis »: a new calculation with the customer (and title) handed
//                      over in the navigation state; « Faire le devis » there lands back on the new quote here.
//   calculator-backed  « Ouvrir le calcul » (draft or sent); on a draft the lines are edited from the calculator, or
//                      « Détacher du calcul » (sales.manage) makes it an ordinary quote.
//   manual draft       « Calculer cette offre »: a calculation with the quote's customer and lines as free lines (labels,
//                      quantities; never a price copied as a cost). The quote stays as it is.
import { withArabic } from '../../i18n';
import { calcCreate, calcDetachQuote, calcForQuote } from '@erp/contract';
import { lazy, Suspense, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useApiClient, useOp, refreshAfterWrite } from '../../api/query';
import { useQueryClient } from '@tanstack/react-query';
import { usePermissions } from '../../shell/context';
import { CalcPdfButton } from '../calculateur/pdf-button';
import type { QuoteDraft, Quote } from './devis.form';

const WonJob = lazy(() => withArabic(import('../calculateur/connections')).then(m => ({ default: m.WonJob })));
const CALC_PATH = '/a/calculateur/calculs';

export function QuoteCalcLink({ draft, rec }: { draft: QuoteDraft; rec: Quote | null }) {
  const { t, i18n } = useTranslation('ventes');
  const perms = usePermissions();
  const navigate = useNavigate();
  const client = useApiClient();
  const queries = useQueryClient();
  const allowed = perms.has('calc.use');
  const link = useOp(calcForQuote, { quoteId: rec?.id ?? '00000000-0000-4000-8000-000000000000' }, { enabled: allowed && rec !== null });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!allowed) return null;

  if (!rec) {
    return (
      <div className="o-calc-link o-calc-link--start">
        {/* a real button with the Calculateur's picture (shots review 2026-12-05: it looked like a note) */}
        <button
          type="button"
          className="o-btn o-btn--secondary o-calc-link__start"
          onClick={() => navigate(CALC_PATH, { state: { calcNew: { customerId: draft.customer?.value ?? null, customerName: draft.customer?.label ?? null, title: null, origin: 'ventes' } } })}
        >
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 21V5l16 16zM7 17v-3.5l3.5 3.5zM3 9h2M3 13h2" />
            <path d="M14 3l5 5-7 7-5 .5.5-5z" />
          </svg>
          {t('devisForm.calc.start')}
        </button>
      </div>
    );
  }
  if (!link.data) return null;
  const estimateId = link.data.estimateId;
  if (estimateId) {
    return (
      <div className="o-alert o-alert--info o-calc-link" role="status">
        {rec.status === 'accepted' && <Suspense fallback={null}><WonJob id={estimateId} /></Suspense>}
        {rec.status === 'draft' && <span>{t('devisForm.calc.linked')}</span>}
        {link.data.outOfDate && <span role="alert">{t('devisForm.calc.outOfDate')}</span>}
        <button type="button" className="o-btn" onClick={() => navigate(`${CALC_PATH}?id=${estimateId}`)}>
          {t('devisForm.calc.open')}
        </button>
        {perms.has('sales.view') && (
          <CalcPdfButton
            estimateId={estimateId}
            kind="annex"
            labels={{ text: t('devisForm.calc.annex'), filed: t('devisForm.calc.annexFiled'), denied: t('devisForm.calc.annexDenied'), failed: t('devisForm.calc.failed') }}
          />
        )}
        {rec.status === 'draft' && perms.has('sales.manage') && (
          <button
            type="button"
            className="o-btn o-btn--link"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setFailed(false);
              try {
                await client.callOp(calcDetachQuote, { quoteId: rec.id });
                await refreshAfterWrite(queries, { only: ['calc.', 'quotes.'] });
              } catch {
                setFailed(true);
              } finally {
                setBusy(false);
              }
            }}
          >
            {t('devisForm.calc.detach')}
          </button>
        )}
        {failed && <span role="alert">{t('devisForm.calc.failed')}</span>}
      </div>
    );
  }
  if (rec.status !== 'draft' || !perms.has('sales.view')) return null;
  return (
    <div className="o-alert o-alert--info o-calc-link">
      <button
        type="button"
        className="o-btn"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setFailed(false);
          try {
            const r = await client.callOp(calcCreate, {
              clientEventId: crypto.randomUUID(),
              templateKey: 'libre',
              customerId: null,
              origin: 'quote_copy',
              fromQuoteId: rec.id,
              lang: i18n.language === 'ar' ? 'ar' : 'fr',
            });
            navigate(`${CALC_PATH}?id=${r.id}`);
          } catch {
            setFailed(true);
          } finally {
            setBusy(false);
          }
        }}
      >
        {t('devisForm.calc.fromQuote')}
      </button>
      {failed && <span role="alert">{t('devisForm.calc.failed')}</span>}
    </div>
  );
}
