// Calculateur › Calculs: the home (the Mosaid IA front door « Décrivez le travail » first, ai-help.tsx; under it the other
// helps and « Nouveau devis à la main », which opens the model tiles in the company's order — Calcul libre first, the
// company's industries next, then the common ones, « Autres métiers » one tap away — and the recent calculations as
// cards) and, with ?id=, the calculation itself (editor.tsx). A calculation opened from Ventes « Nouveau devis » arrives
// with the customer and title in the navigation state (never in the URL) and remembers it came from Ventes.
import { calcAiState, calcCreate, calcHome, opportunitiesCreateCalc } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel } from '../../shell/context';
import { useMediaQuery } from '../../styles/useMediaQuery';
import { ControlPanel, NewLabel } from '../../views/ControlPanel';
import { showStubs } from '../../views/replica';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { CalcAiHelp } from './ai-help';
import { CalcEditor } from './editor';
import { money, Refusal, SP, StatusChip, useCalcWrite } from './ui';
import './calc.css';
import './chips.css';

/**
 * What Ventes « Calculer avec le Calculateur de devis » and the CRM card's « Calculer » hand over (navigation state).
 * From a card (origin 'crm') only the card's id travels: the customer and the title are read by the server from the card.
 */
export interface CalcNewState {
  calcNew?: { customerId: string | null; customerName?: string | null; title?: string | null; origin: 'ventes' | 'crm'; opportunityId?: string };
}

export const CALC_PATH = '/a/calculateur/calculs';
export const calcPath = (id: string) => `${CALC_PATH}?id=${id}`;

/** The picture keys calc.css draws. An unknown or empty key gives no slot (the text then starts at the edge). */
const PICTURES = new Set(['libre', 'btp', 'negoce', 'atelier', 'services', 'charpente', 'second_oeuvre', 'peinture', 'menuiserie', 'transport']);
export const picKey = (k: string | null | undefined): string | undefined => (k && PICTURES.has(k) ? k : undefined);

/** `openSignal`: given when the page header has its « Nouveau » (a computer): the home then has no wide button of its own. */
export function Home({ openSignal }: { openSignal?: number }) {
  const { t, i18n } = useTranslation(['calc', 'views']);
  const client = useApiClient();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as CalcNewState | null)?.calcNew ?? null;
  const home = useOp(calcHome, {});
  // the same read as the front door (ai-help.tsx): the box is shown only when it says « Décrire le travail » is on
  const aiState = useOp(calcAiState, {});
  const aiBox = !aiState.isError && aiState.data?.suggest === true;
  const write = useCalcWrite();
  const [others, setOthers] = useState(false);
  const [picking, setPicking] = useState(from !== null);
  // the « Nouveau » of the control panel (every list has one) opens the same model choice as the big button
  const [lastSignal, setLastSignal] = useState(openSignal);
  if (openSignal !== lastSignal) {
    setLastSignal(openSignal);
    if (openSignal) setPicking(true);
  }
  const lang = i18n.language === 'ar' ? 'ar' : 'fr';

  async function start(templateKey: string) {
    const r = await write.run(() =>
      from?.origin === 'crm' && from.opportunityId
        ? client.callOp(opportunitiesCreateCalc, { clientEventId: crypto.randomUUID(), opportunityId: from.opportunityId, templateKey, lang })
        : client.callOp(calcCreate, {
            clientEventId: crypto.randomUUID(),
            templateKey,
            lang,
            customerId: from?.customerId ?? null,
            origin: from?.origin === 'ventes' ? 'ventes' : 'calculateur',
            fromQuoteId: null,
            ...(from?.title ? { title: from.title } : {}),
          }),
    );
    if (r) navigate(`${CALC_PATH}?id=${r.id}`);
  }

  if (home.isPending) return <Loading rows={4} />;
  if (home.isError) return <ErrorState error={home.error} onRetry={() => void home.refetch()} message={t('errors.load')} />;
  const tiles = home.data.templates;
  const first = tiles.filter((x) => x.rank !== 'other');
  const rest = tiles.filter((x) => x.rank === 'other');
  // no trade chosen: nothing is ranked above the others, so every model is shown at once (not hidden under « Autres métiers »)
  const noTrade = first.every((x) => x.rank === 'free');
  const name = (x: (typeof tiles)[number]) => x.name[lang];

  return (
    <div className="o-calc-home">
      {from && (
        <p className="o-calc-note" data-tone="info">
          {from.origin === 'crm' ? t('home.fromCrm', { name: from.title ?? from.customerName ?? '' }) : t('home.fromVentes', { customer: from.customerName ?? '' })}
        </p>
      )}
      <CalcAiHelp manual={{ open: picking, onToggle: () => setPicking((p) => !p), inHeader: openSignal !== undefined }}>
        {picking && (
          <section aria-labelledby="calc-models" className="o-calc-models">
            <h2 id="calc-models" className="o-calc-h2">
              {t('home.models')}
            </h2>
            <ul className="o-calc-tiles">
              {(noTrade ? tiles : first).map((x) => (
                <li key={x.id}>
                  <button type="button" className="o-calc-tile" data-rank={x.rank} disabled={write.busy} onClick={() => void start(x.key)}>
                    <span className="o-calc-tile__pic" data-picture={picKey(x.picture)} aria-hidden="true" />
                    <span className="o-calc-tile__name">{name(x)}</span>
                    {x.description && <span className="o-calc-tile__help">{x.description[lang]}</span>}
                  </button>
                </li>
              ))}
            </ul>
            {!noTrade && rest.length > 0 && (
              <>
                <button type="button" className="o-btn o-btn--secondary o-calc-others" aria-expanded={others} onClick={() => setOthers((o) => !o)}>
                  <span aria-hidden="true" className={others ? undefined : 'mo-mirror'}>{others ? '▾' : '▸'}</span>{SP}
                  {t('home.otherTrades')}
                </button>
                {others && (
                  <ul className="o-calc-tiles">
                    {rest.map((x) => (
                      <li key={x.id}>
                        <button type="button" className="o-calc-tile" data-rank={x.rank} disabled={write.busy} onClick={() => void start(x.key)}>
                          <span className="o-calc-tile__pic" data-picture={picKey(x.picture)} aria-hidden="true" />
                          <span className="o-calc-tile__name">{name(x)}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </section>
        )}
      </CalcAiHelp>
      <Refusal code={write.refusal} />
      <section aria-labelledby="calc-recent">
        <h2 id="calc-recent" className="o-calc-h2">
          {t('home.recent')}
        </h2>
        {home.data.recent.length === 0 ? (
          openSignal === undefined || aiBox || picking ? (
            <Empty title={t('home.emptyTitle')} help={t(aiBox ? 'home.emptyHelp' : openSignal === undefined ? 'home.emptyHelpManual' : 'home.emptyHelpNew')} />
          ) : (
            // one empty state on every screen: the same « Nouveau », solid here and outlined in the header
            <div className="o-list-empty">
              <Empty title={t('home.emptyTitle')} help={t('home.emptyHelpList')} action={{ label: t('views:new'), onClick: () => setPicking(true) }} />
            </div>
          )
        ) : (
          <ul className="o-calc-cards">
            {home.data.recent.map((r) => (
              <li key={r.id}>
                <button type="button" className="o-calc-card" onClick={() => navigate(`${CALC_PATH}?id=${r.id}`)}>
                  {/* a recent card always has a picture: its model's, else the « Calcul libre » pencil */}
                  <span className="o-calc-tile__pic" data-picture={picKey(r.picture) ?? 'libre'} aria-hidden="true" />
                  <span className="o-calc-card__body">
                    <span className="o-calc-card__title">{r.title}</span>
                    <span className="o-calc-card__customer">{r.customerName ?? t('home.noCustomer')}</span>
                    {r.version > 1 && <span className="o-calc-card__version">{t('home.version', { n: r.version })}</span>}
                  </span>
                  <span className="o-calc-card__side">
                    <bdi className="o-calc-card__price" dir="ltr">
                      {money(r.priceCentimes)}
                    </bdi>
                    <StatusChip status={r.status} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export function CalcPage() {
  const a = useAction();
  const label = useLabel();
  const [params] = useSearchParams();
  const id = params.get('id');
  const { t } = useTranslation(['calc', 'views']);
  const phone = useMediaQuery('(width < 48em)');
  // the header's « Nouveau », as on every list; it stays quiet where Mosaid IA's box is the page's main action
  const ai = useOp(calcAiState, {});
  const [signal, setSignal] = useState(0);
  const inHeader = !id && !phone && !showStubs();
  const create = inHeader && (
    <button type="button" className={`o-btn o-btn--${ai.data?.suggest === true && !ai.isError ? 'secondary' : 'primary'}`} onClick={() => setSignal((n) => n + 1)}>
      <NewLabel>{t('views:new')}</NewLabel>
    </button>
  );
  const crumbs = <Breadcrumbs crumbs={id ? [{ label: label(a.action.titleKey), to: CALC_PATH }, { label: t('editor.crumb') }] : [{ label: label(a.action.titleKey) }]} />;
  return (
    <div className="o-list-view o-calc">
      <ControlPanel start={crumbs} create={create} />
      <div className="o-content">{id ? <CalcEditor id={id} /> : <Home {...(inHeader ? { openSignal: signal } : {})} />}</div>
    </div>
  );
}
