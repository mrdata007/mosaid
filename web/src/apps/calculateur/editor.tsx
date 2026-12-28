// Calculateur — one calculation. Phone: guided steps, one thing per screen (Mesures, Lignes, Tarifs, Résultat, Devis);
// desktop: the same panels side by side, the lines as a table (groups, sections, lines; a per-unit section shows its
// sous-détail in place). Every edit is saved by itself (calc.save: changed rows by id, quantities only; money through
// calc.costs_set / calc.price_set, calc.price only), with the revision the screen started from: someone else's change
// meanwhile answers « recharger ». No money on screen without calc.price (the server sends none). Numbers stay LTR (bdi).
import {
  calcApplyRates,
  calcAskPrice,
  calcCostsSet,
  calcGet,
  calcItems,
  calcLibrariesRows,
  calcPriceBase,
  calcPriceBaseUseLine,
  calcPriceBaseUseRate,
  calcOwnHints,
  calcPriceSet,
  calcPurchasePrices,
  calcQuotePreview,
  calcRatesAmounts,
  calcRatesList,
  calcRatesSave,
  calcRefreshCosts,
  calcSave,
  calcToQuote,
  calcUpdateQuote,
  customersCreate,
  type CalcEstimate,
  type CalcPriceBaseRow,
  type z,
  type CalcLinePatch,
  type CalcPatch,
} from '@erp/contract';
import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { FactoryCost, WonJob, TenderWriteback } from './connections';
import { useApiClient, useOp } from '../../api/query';
import { usePermissions } from '../../shell/context';
import { Dropdown } from '../../views/Dropdown';
import { MoreIcon } from '../../views/icons';
import { ErrorState, Loading } from '../../views/states/states';
import { PartnerPicker } from '../partner-pick';
import { QUOTE_PATH } from '../ventes/links';
import { KindIcon, SendIcon } from './kinds';
import {
  bpOf, centimesOf, chunkPatch, dayText, lineErrorParts, keyUnitValue, lineToPatch, linesOf, isEmptyCalc, marginFigures, marginTone, newLine, qtyShow, qtyText, sliderMax, unitText,
  type CalcLine, type CalcSection,
} from './logic';
import { CalcPdfActions } from './pdf';
import { NewVersionForm, ReasonNote, ResultTools } from './compare';
import { PriceListPicker } from './pricelists';
import { failedSaves, lineWithPending, queueSave } from './save-queue';
import { cat, money, NO, OK, PartError, PCT, Refusal, SP, StatusChip, useCalcWrite, useIsPhone, useStockValuedTtc, WARN } from './ui';

type CalcPriceBaseRowT = z.infer<typeof CalcPriceBaseRow>;
type Lang = 'fr' | 'ar';
const STEPS = ['mesures', 'lignes', 'tarifs', 'resultat', 'devis'] as const;
type Step = (typeof STEPS)[number];

/** Fired by the checks list: the line with this id must open and take the cursor in its price box. */
const FOCUS_PRICE = 'calc-focus-price';
let pendingPriceFocus: string | null = null;

/** What a field's save answers: null = refused or lost, false = not sent (the typed text cannot be read). */
type Saved = Promise<unknown> | false | void;

/** An input saved when left (blur or Enter), only when changed. While the typed value is not saved it carries
 * data-unsaved: « Faire le devis » refuses then. */
function CommitInput({ value, onCommit, label, numeric, ltr, className, disabled, priceField }: { value: string; onCommit: (v: string) => Saved; label: string; numeric?: boolean; ltr?: boolean; className?: string; disabled?: boolean; priceField?: boolean }) {
  const [v, setV] = useState(value);
  // the saved value changed (after a save or a reload): show it (state adjusted during render, no effect)
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    setV(value);
  }
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    delete box.current?.dataset.unsaved;
  }, [value]);
  const commit = () => {
    const el = box.current!;
    delete el.dataset.unsaved;
    if (v === value) return;
    const unsaved = () => {
      el.dataset.unsaved = '';
    };
    const sent = onCommit(v);
    if (sent === false) unsaved();
    else void sent?.then((r) => r === null && unsaved());
  };
  return (
    <input
      ref={box}
      className={`o-field__input ${className ?? ''}`}
      aria-label={label}
      data-price-field={priceField || undefined}
      value={v}
      disabled={disabled}
      dir={numeric || ltr ? 'ltr' : undefined}
      inputMode={numeric ? 'decimal' : undefined}
      autoComplete="off"
      onChange={(e) => setV(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
      }}
    />
  );
}

function Panel({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="o-calc-panel" aria-labelledby={id}>
      <h2 id={id} className="o-calc-h2">
        {title}
      </h2>
      {children}
    </section>
  );
}

export function CalcEditor({ id }: { id: string }) {
  const { t, i18n } = useTranslation('calc');
  const q = useOp(calcGet, { id });
  const [params] = useSearchParams();
  const phone = useIsPhone();
  const [step, setStep] = useState<Step>('mesures');
  // phone: the Mesures step asks one question per screen (architecture §7); this is the question shown
  const [question, setQuestion] = useState(0);
  // « Voir la ligne » from the checks: on the phone the lines are another screen, go there first
  useEffect(() => {
    if (!phone) return;
    const jump = () => setStep('lignes');
    window.addEventListener(FOCUS_PRICE, jump);
    return () => window.removeEventListener(FOCUS_PRICE, jump);
  }, [phone]);
  if (q.isPending) return <Loading rows={6} />;
  if (q.isError) return <ErrorState back="/a/calculateur/calculs" error={q.error} onRetry={() => void q.refetch()} message={t('errors.load')} />;
  const e = q.data;
  const lang: Lang = i18n.language === 'ar' ? 'ar' : 'fr';
  const steps = STEPS.filter((s) => (s === 'mesures' ? e.variables.length > 0 : s === 'tarifs' ? e.canPrice && e.rateKeys.length > 0 : s === 'resultat' ? e.canSell : true));
  const cur = steps.includes(step) ? step : steps[0]!;
  const at = steps.indexOf(cur);
  const lastQuestion = Math.max(0, e.variables.length - 1);
  const shownQuestion = Math.min(question, lastQuestion);
  const go = (s: Step, q2 = 0) => {
    setStep(s);
    setQuestion(q2);
    // a new screen starts at its top (the wizard's buttons sit at the bottom of a long step)
    if (typeof window.scrollTo === 'function') window.scrollTo({ top: 0 });
  };
  const next = () => (cur === 'mesures' && shownQuestion < lastQuestion ? go('mesures', shownQuestion + 1) : at < steps.length - 1 && go(steps[at + 1]!));
  const previous = () => (cur === 'mesures' && shownQuestion > 0 ? go('mesures', shownQuestion - 1) : at > 0 && go(steps[at - 1]!, steps[at - 1] === 'mesures' ? lastQuestion : 0));
  const hasPrevious = at > 0 || (cur === 'mesures' && shownQuestion > 0);
  const hasNext = at < steps.length - 1 || (cur === 'mesures' && shownQuestion < lastQuestion);
  const panel = (s: Step) =>
    s === 'mesures' ? <Measures key={s} e={e} lang={lang} only={phone ? shownQuestion : undefined} />
    : s === 'lignes' ? <Lines key={s} e={e} lang={lang} phone={phone} />
    : s === 'tarifs' ? <RatesStep key={s} e={e} lang={lang} />
    : s === 'resultat' ? <Result key={s} e={e} lang={lang} tools={e.canPrice ? <ResultTools e={e} /> : undefined} />
    : <QuoteStep key={s} e={e} lang={lang} phone={phone} />;
  return (
    <div className="o-calc-editor" data-phone={phone || undefined}>
      <Header e={e} phone={phone} />
      {e.status === 'won' && <WonJob id={e.id} />}
      {params.get('tender') && <TenderWriteback e={e} tenderId={params.get('tender')!} />}
      {phone ? (
        <>
          <nav className="o-calc-steps" aria-label={t('editor.steps')} style={{ '--o-calc-steps': steps.length } as CSSProperties}>
            <ol>
              {steps.map((s, i) => (
                <li key={s}>
                  <button type="button" aria-current={s === cur ? 'step' : undefined} data-done={i < at || undefined} onClick={() => go(s)}>
                    <bdi dir="ltr" className="o-calc-steps__n">{i + 1}</bdi>
                    <span className="o-calc-steps__label">{t(`steps.${s}`)}</span>
                  </button>
                </li>
              ))}
            </ol>
          </nav>
          {panel(cur)}
          <div className="o-calc-actions o-calc-actions--wizard">
            {hasPrevious && (
              <button type="button" className="o-btn" onClick={previous}>
                {t('editor.previous')}
              </button>
            )}
            {hasNext && (
              <button type="button" className="o-btn o-btn--primary" onClick={next}>
                {t('editor.next')}
              </button>
            )}
          </div>
        </>
      ) : (
        <div className="o-calc-desk">
          <div className="o-calc-desk__main">
            {e.variables.length > 0 && panel('mesures')}
            {panel('lignes')}
            {/* aléas, « Et si… » and the versions compare two sets of figures: the wide column, not beside the lines */}
            {e.canPrice && e.canSell && (
              <details className="o-calc-more o-calc-tools">
                <summary>{t('editor.tools')}</summary>
                <div className="o-calc-more__tools"><ResultTools e={e} /></div>
              </details>
            )}
          </div>
          <div className="o-calc-desk__side">
            {panel('devis')}
          </div>
        </div>
      )}
    </div>
  );
}

/** The save runner of one calculation (changed rows only; a big change is cut in chunks under the request limit). The
 * saves of one calculation wait for each other (save-queue.ts): quick edits of one person never refuse each other. */
function useSave(e: CalcEstimate) {
  const client = useApiClient();
  const write = useCalcWrite();
  const send = (patch: CalcPatch) =>
    queueSave(e.id, e.revision, async (from) => {
      let revision = from;
      for (const part of chunkPatch(patch)) revision = (await client.callOp(calcSave, { id: e.id, revision, patch: part })).revision;
      return revision;
    });
  const save = (patch: CalcPatch) => write.run(() => send(patch));
  const line = (l: CalcLine, change: Partial<CalcLinePatch>) => {
    const p = lineWithPending(e.id, e.revision, lineToPatch(l), change);
    return write.run(async () => {
      try {
        const to = await send({ lines: { upsert: [p.patch], remove: [] } });
        p.done(to);
        return to;
      } catch (err) {
        p.done(null);
        throw err;
      }
    });
  };
  const costs = (lines: Parameters<typeof client.callOp<typeof calcCostsSet>>[1]['lines']) =>
    write.run(() => queueSave(e.id, e.revision, async (revision) => (await client.callOp(calcCostsSet, { id: e.id, revision, lines })).revision));
  const price = (input: Omit<Parameters<typeof client.callOp<typeof calcPriceSet>>[1], 'id' | 'revision' | 'convertRates' | 'sections' | 'lines'> & Partial<Pick<Parameters<typeof client.callOp<typeof calcPriceSet>>[1], 'sections' | 'lines' | 'convertRates'>>) =>
    write.run(() => queueSave(e.id, e.revision, async (revision) => (await client.callOp(calcPriceSet, { convertRates: true, sections: [], lines: [], ...input, id: e.id, revision })).revision));
  return { ...write, save, line, costs, price };
}

/** The customer of the calculation: the name with « Changer », or the picker (and « Nouveau client » with partners.edit). */
function CustomerBox({ e }: { e: CalcEstimate }) {
  const { t } = useTranslation('calc');
  const s = useSave(e);
  const client = useApiClient();
  const [customerText, setCustomerText] = useState('');
  const perms = usePermissions();
  return (
    <div className="o-calc-header__customer">
      {e.customerName ? (
        <p>
          {t('editor.customer')} <strong>{e.customerName}</strong>{SP}
          {!e.frozen && !e.quoteId && (
            <button type="button" className="o-btn o-btn--secondary o-calc-change" onClick={() => void s.save({ customerId: null })}>
              {t('editor.changeCustomer')}
            </button>
          )}
        </p>
      ) : (
        !e.frozen && (
          <div className="o-calc-customer">
            <PartnerPicker
              side="customer"
              text={customerText}
              onText={setCustomerText}
              onPick={(p) => void s.save({ customerId: p.id })}
              labels={{ field: t('editor.customer'), placeholder: t('editor.customerPlaceholder'), loading: t('editor.loading'), none: t('editor.noCustomerFound'), failed: t('errors.loadReload') }}
            />
            {perms.has('partners.edit') && customerText.trim().length >= 2 && (
              <button
                type="button"
                className="o-btn"
                disabled={s.busy}
                onClick={async () => {
                  const r = await s.run(() => client.callOp(customersCreate, { name: customerText.trim(), legal: {} }));
                  if (r) void s.save({ customerId: r.id });
                }}
              >
                {t('editor.newProspect', { name: customerText.trim() })}
              </button>
            )}
          </div>
        )
      )}
      <Refusal code={s.refusal} />
    </div>
  );
}

/** Title, status, versions; the customer on desktop. On the phone the header stays short: the customer is asked at the
 * Devis step (architecture §7 step 6) and only its name is recalled here. */
function Header({ e, phone }: { e: CalcEstimate; phone: boolean }) {
  const { t } = useTranslation('calc');
  const s = useSave(e);
  return (
    <header className="o-calc-header" data-phone={phone || undefined}>
      <div className="o-calc-header__title">
        <CommitInput value={e.title} label={t('editor.title')} disabled={e.frozen} onCommit={(v) => (v.trim() ? s.save({ title: v.trim() }) : false)} className="o-calc-title" />
        <StatusChip status={e.status} />
        {e.version > 1 && <span className="o-calc-chip">{t('home.version', { n: e.version })}</span>}
        {e.openQuotes > 0 && <span className="o-calc-chip" data-tone="warning">{t('editor.openQuotes', { count: e.openQuotes + (e.quoteId ? 1 : 0) })}</span>}
        {phone && e.customerName && <span className="o-calc-header__who">{e.customerName}</span>}
      </div>
      {!phone && <CustomerBox e={e} />}
      {e.frozen && (
        <div className="o-calc-note" data-tone="info" role="status">
          {t('editor.frozen')}{SP}
          <NewVersionForm e={e} />
        </div>
      )}
      <ReasonNote e={e} />
      <Refusal code={s.refusal} />
    </header>
  );
}

/** Mesures. Desktop: every question in one panel. Phone (`only`): one question per screen, its unit written large, with
 * « Question n sur N »; the wizard's Suivant goes to the next question, then to the next step. */
function Measures({ e, lang, only }: { e: CalcEstimate; lang: Lang; only?: number }) {
  const { t } = useTranslation('calc');
  const s = useSave(e);
  const [bad, setBad] = useState<string | null>(null);
  const list = only === undefined ? e.variables : e.variables.slice(only, only + 1);
  return (
    <Panel id="calc-mesures" title={t('steps.mesures')}>
      {only !== undefined && e.variables.length > 1 && (
        <p className="o-calc-progress" aria-live="polite">{t('editor.question', { n: only + 1, total: e.variables.length })}</p>
      )}
      <ul className="o-calc-measures" data-one={only !== undefined || undefined}>
        {list.map((v) => (
          <li key={v.key} className="o-field">
            <label className="o-field__label">
              <span className="o-calc-measure__q">{lang === 'ar' ? v.labelAr : v.labelFr}</span>
              <span className="o-calc-measure">
                <CommitInput
                  value={qtyShow(v.value)}
                  numeric
                  label={lang === 'ar' ? v.labelAr : v.labelFr}
                  disabled={e.frozen}
                  className="o-calc-big-input"
                  onCommit={(x) => {
                    const q = qtyText(x);
                    if (q === 'bad') {
                      setBad(v.key);
                      return false;
                    }
                    setBad(null);
                    return s.save({ variables: [{ key: v.key, value: q }] });
                  }}
                />
                {v.unit && <span className="o-calc-unit o-calc-unit--big">{unitText(v.unit, lang)}</span>}
              </span>
            </label>
            {bad === v.key && <p className="o-calc-note" data-tone="danger">{t('editor.badNumber')}</p>}
          </li>
        ))}
      </ul>
      <Refusal code={s.refusal} />
    </Panel>
  );
}

function Lines({ e, lang, phone }: { e: CalcEstimate; lang: Lang; phone: boolean }) {
  const { t } = useTranslation('calc');
  const s = useSave(e);
  const sections = [...e.sections].sort((a, b) => a.position - b.position);
  const groups = new Map(e.groups.map((g) => [g.id, g]));
  // a group title above the first section of each run of sections in that group
  const heads = sections.map((sec, i) => (sec.groupId && sec.groupId !== sections[i - 1]?.groupId ? groups.get(sec.groupId) ?? null : null));
  return (
    <Panel id="calc-lignes" title={t('steps.lignes')}>
      {sections.map((sec, i) => {
        const head = heads[i];
        return (
          <div key={sec.id}>
            {head && <h3 className="o-calc-group">{head.title}</h3>}
            <SectionBlock e={e} sec={sec} lang={lang} phone={phone} />
          </div>
        );
      })}
      {!e.frozen && (
        <button
          type="button"
          className="o-btn o-btn--secondary"
          disabled={s.busy}
          onClick={() =>
            void s.save({
              sections: { upsert: [{ id: crypto.randomUUID(), groupId: null, position: (sections.at(-1)?.position ?? 0) + 1, title: t('editor.newSection'), mode: 'lines', priceNo: null, unit: null, qty: null }], remove: [] },
            })
          }
        >
          {t('editor.addSection')}
        </button>
      )}
      <Refusal code={s.refusal} />
    </Panel>
  );
}

/** The rate kind for a line kind (a rate the company fills from the Tarifs step). */
const kindOf = (k: string | undefined): 'labour' | 'machine' | 'subcontract' | 'transport' | 'material' | 'other' =>
  k === 'labour' || k === 'machine' || k === 'subcontract' || k === 'transport' || k === 'material' ? k : 'other';

const KINDS = ['material', 'labour', 'machine', 'subcontract', 'transport', 'other', 'percent'] as const;

function SectionBlock({ e, sec, lang, phone }: { e: CalcEstimate; sec: CalcSection; lang: Lang; phone: boolean }) {
  const { t } = useTranslation('calc');
  const s = useSave(e);
  const lines = linesOf(e, sec.id);
  const secPatch = (change: Partial<{ title: string; qty: string | null }>) => ({
    sections: { upsert: [{ id: sec.id, groupId: sec.groupId, position: sec.position, title: sec.title, mode: sec.mode, priceNo: sec.priceNo, unit: sec.unit, qty: sec.qty === null ? null : qtyText(qtyShow(sec.qty)) as string | null, ...change }], remove: [] },
  });
  return (
    <div className="o-calc-section" data-mode={sec.mode}>
      <div className="o-calc-section__head">
        {sec.priceNo && <bdi className="o-calc-priceno">{sec.priceNo}</bdi>}
        <CommitInput value={sec.title} label={t('editor.sectionTitle')} disabled={e.frozen} onCommit={(v) => (v.trim() ? s.save(secPatch({ title: v.trim() })) : false)} />
        {sec.mode === 'per_unit' && (
          <span className="o-calc-measure">
            <CommitInput
              value={qtyShow(sec.qty)}
              numeric
              label={t('editor.sectionQty')}
              disabled={e.frozen}
              onCommit={(v) => {
                const q = qtyText(v);
                return q !== 'bad' && s.save(secPatch({ qty: q ?? '0' }));
              }}
            />
            <span className="o-calc-unit">{unitText(sec.unit, lang)}</span>
          </span>
        )}
        {e.canPrice && (
          <span className="o-calc-section__money">
            {sec.mode === 'per_unit' && <span className="o-calc-fig"><span className="o-calc-fig__label">{t('editor.unitCost')}</span> <bdi dir="ltr">{money(sec.unitCostCentimes)}</bdi></span>}
            <span className="o-calc-fig"><span className="o-calc-fig__label">{t('editor.cost')}</span> <bdi dir="ltr">{money(sec.costCentimes)}</bdi></span>
            <span className="o-calc-fig"><span className="o-calc-fig__label">{t('editor.price')}</span> <bdi dir="ltr">{money(sec.priceCentimes)}</bdi></span>
          </span>
        )}
      </div>
      {sec.mode === 'per_unit' && <p className="o-calc-help">{t('editor.perUnitHelp', { unit: unitText(sec.unit, lang) })}</p>}
      {phone ? (
        <ul className="o-calc-lcs" aria-label={sec.title}>
          {lines.map((l) => (
            <LineRow key={l.id} e={e} l={l} lang={lang} phone />
          ))}
        </ul>
      ) : (
        <div className="o-calc-lines" role="table" aria-label={sec.title} data-price={e.canPrice || undefined}>
          <div className="o-calc-line o-calc-line--head" role="row">
            <span role="columnheader">{t('cols.line')}</span>
            <span role="columnheader">{t('cols.qty')}</span>
            {e.canPrice && <span role="columnheader" aria-label={t('cols.unitCost')} className="o-calc-num">{t('cols.unitCostShort')}</span>}
            {e.canPrice && <span role="columnheader" className="o-calc-num o-calc-line__money-head"><span>{t('cols.cost')}</span><span>{t('editor.price')}</span></span>}
            <span role="columnheader"><span className="o-sr-only">{t('cols.actions')}</span></span>
          </div>
          {lines.map((l) => (
            <LineRow key={l.id} e={e} l={l} lang={lang} phone={false} />
          ))}
        </div>
      )}
      {!e.frozen && (
        <div className="o-calc-add">
          <Dropdown
            button={<><span aria-hidden="true">{PLUS}</span>{t('editor.addLine')}</>}
            buttonClassName="o-btn o-btn--secondary o-calc-add__btn"
            menuClassName="o-menu o-calc-add__menu"
          >
            {(close) =>
              KINDS.map((k) => (
                <button
                  key={k}
                  type="button"
                  role="menuitem"
                  className="o-menu__item o-calc-add__item"
                  disabled={s.busy}
                  onClick={() => {
                    close();
                    void s.save({ lines: { upsert: [newLine(e, sec.id, k, t(`kinds.${k}`), crypto.randomUUID())], remove: [] } });
                  }}
                >
                  <span className="o-calc-kind__pic" data-kind={k}><KindIcon kind={k} /></span>
                  {t(`kinds.${k}`)}
                </button>
              ))
            }
          </Dropdown>
        </div>
      )}
      <Refusal code={s.refusal} />
    </div>
  );
}

const PLUS = '+ ';
const TIMES = ' × ';

/** The three line actions in one menu (« Article du stock », « Prix depuis mes achats », « Enlever »): one button per line. */
function LineMenu({ label, actions }: { label: string; actions: { key: string; text: string; danger?: boolean; run: () => void }[] }) {
  if (actions.length === 0) return null;
  return (
    <Dropdown label={label} button={<MoreIcon />} buttonClassName="o-btn o-btn--secondary o-calc-line__menu" menuClassName="o-menu" align="end">
      {(close) =>
        actions.map((a) => (
          <button
            key={a.key}
            type="button"
            role="menuitem"
            className="o-menu__item"
            data-destructive={a.danger || undefined}
            onClick={() => {
              close();
              a.run();
            }}
          >
            {a.text}
          </button>
        ))
      }
    </Dropdown>
  );
}

/**
 * One line. Desktop: a table row. Phone: a card — the kind's picture, the name, the quantity and the cost in big figures
 * with their labels, readable chips (quantity source, cost source, « Fabriqué »), a red dot when a price is missing; the
 * boxes open on a tap (« Modifier ») so a long model stays a short page. The three actions sit in one menu.
 */
function LineRow({ e, l, lang, phone }: { e: CalcEstimate; l: CalcLine; lang: Lang; phone: boolean }) {
  const { t } = useTranslation('calc');
  const s = useSave(e);
  const perms = usePermissions();
  const [open, setOpen] = useState<null | 'item' | 'purchase'>(null);
  const [bad, setBad] = useState(false);
  const [editing, setEditing] = useState(false);
  const ro = e.frozen;
  // « Voir la ligne » in the checks: open this line (phone card) and put the cursor in its price box
  useEffect(() => {
    const take = () => {
      if (pendingPriceFocus !== l.id) return;
      pendingPriceFocus = null;
      setEditing(true);
      window.setTimeout(() => document.querySelector<HTMLInputElement>(`#calc-line-${CSS.escape(l.id)} input[data-price-field]`)?.focus(), 0);
    };
    take(); // the phone shows the lines only after the jump: the card is born with the request waiting
    window.addEventListener(FOCUS_PRICE, take);
    return () => window.removeEventListener(FOCUS_PRICE, take);
  }, [l.id]);
  const unit = unitText(l.unit, lang);
  const basisNote = l.costBasis && l.costBasis > 1 ? t('editor.perBasis', { n: l.costBasis }) : '';
  const kindWord = t(`kinds.${l.kind}`);
  const actions = [
    ...(!ro && l.kind === 'material' ? [{ key: 'item', text: t('editor.pickItem'), run: () => setOpen(open === 'item' ? null : 'item') }] : []),
    ...(!ro && e.canPrice && perms.has('purchase_prices.view') && l.kind !== 'percent'
      ? [{ key: 'purchase', text: t('editor.fromPurchases'), run: () => setOpen(open === 'purchase' ? null : 'purchase') }]
      : []),
    ...(!ro ? [{ key: 'remove', text: t('editor.removeLine'), danger: true, run: () => void s.save({ lines: { upsert: [], remove: [l.id] } }) }] : []),
  ];
  const menu = <LineMenu label={t('editor.lineActions', { label: l.label })} actions={actions} />;

  const labelEditor = (
    <>
      <CommitInput value={l.label} label={t('cols.line')} disabled={ro} onCommit={(v) => (v.trim() ? s.line(l, { label: v.trim() }) : false)} />
      {l.itemName && <span className="o-calc-help">{t('editor.item', { name: l.itemName })}</span>}
      {l.libraryKey && <LibraryRowSelect e={e} l={l} lang={lang} />}
    </>
  );
  const qtyEditor =
    l.kind === 'percent' ? (
      e.canPrice ? (
        <label className="o-calc-inline">
          <span className="o-calc-suffix">
          <CommitInput
            value={l.percentBp === null ? '' : String(l.percentBp / 100).replace('.', ',')}
            numeric
            label={t('editor.percent')}
            disabled={ro}
            onCommit={(v) => {
              const bp = bpOf(v);
              if (bp === null) {
                setBad(true);
                return false;
              }
              setBad(false);
              return s.costs([{ lineId: l.id, percentBp: bp }]);
            }}
          />
          <span>{PCT}</span>
          </span>
        </label>
      ) : (
        <span className="o-calc-help">{t('editor.percentHidden')}</span>
      )
    ) : l.qtyFormula ? (
      <span className="o-calc-inputs">
        {Object.keys(l.inputs).map((k) => (
          <label key={k} className="o-calc-inline">
            <span className="o-calc-help">{l.inputLabels[k]?.[lang] ?? k}</span>
            <CommitInput
              value={qtyShow(l.inputs[k] ?? null)}
              numeric
              label={l.inputLabels[k]?.[lang] ?? k}
              disabled={ro}
              className={l.state === 'error' && l.errorCode === 'missing_input' && l.errorDetail === k ? 'o-calc-input--missing' : undefined}
              onCommit={(v) => {
                const q = qtyText(v);
                if (q === 'bad') {
                  setBad(true);
                  return false;
                }
                setBad(false);
                return s.line(l, { inputs: { ...lineToPatch(l).inputs, [k]: q } });
              }}
            />
            {l.inputLabels[k]?.unit && <span className="o-calc-unit">{unitText(l.inputLabels[k]!.unit, lang)}</span>}
          </label>
        ))}
        <details className="o-calc-advanced">
          <summary>{t('editor.advanced')}</summary>
          {/* who may change it reads it in the field: never the same formula twice */}
          {perms.has('calc.templates') && !ro ? (
            <CommitInput value={l.qtyFormula} label={t('editor.formula')} className="o-calc-formula" ltr onCommit={(v) => (v.trim() ? s.line(l, { qtyFormula: v.trim() }) : false)} />
          ) : (
            <bdi dir="ltr" className="o-calc-formula">{l.qtyFormula}</bdi>
          )}
        </details>
      </span>
    ) : (
      <span className="o-calc-measure">
        <CommitInput
          value={qtyShow(l.qtyTyped)}
          numeric
          label={t('cols.qty')}
          disabled={ro}
          onCommit={(v) => {
            const q = qtyText(v);
            if (q === 'bad') {
              setBad(true);
              return false;
            }
            setBad(false);
            return s.line(l, { qtyTyped: q ?? '0' });
          }}
        />
        <span className="o-calc-unit">{unit}</span>
      </span>
    );
  const badNote = bad && <span className="o-calc-note" data-tone="danger">{t('editor.badNumber')}</span>;
  const resultView = (
    <>
      {l.state === 'inactive' && <span className="o-calc-muted">{t('editor.unused')}</span>}
      {l.state === 'active' && (
        <span className="o-calc-qty">
          <bdi dir="ltr">{qtyShow(l.qty)}</bdi> {unitText(l.unit, lang, l.qty)}
          {l.qtyNet !== l.qty && <span className="o-calc-help"> {t('editor.net', { qty: qtyShow(l.qtyNet) })}</span>}
        </span>
      )}
    </>
  );
  const problem = lineErrorParts(l.errorCode, l.errorDetail, l.inputLabels, lang, e);
  const errorNote = l.state === 'error' && (
    <span className="o-calc-note" data-tone="danger">{WARN}{t(`lineErrors.${problem.key}` as 'lineErrors.syntax', { detail: problem.detail })}</span>
  );
  const chips = (
    <span className="o-calc-tags">
      {/* where the figures come from, one or two short words (« Formule · Tarif »); a typed quantity says nothing */}
      {(l.qtyOrigin !== 'typed' || (e.canPrice && l.costSource && !(l.manufactured && l.costSource === 'factory'))) && (
        <span className="o-calc-source" data-badge={l.qtyOrigin}>
          {[
            ...(l.qtyOrigin !== 'typed' ? [t(`badges.qty.${l.qtyOrigin}`)] : []),
            ...(e.canPrice && l.costSource && !(l.manufactured && l.costSource === 'factory') ? [t(`badges.cost.${l.costSource}`)] : []),
          ].join(' · ')}
        </span>
      )}
      {l.manufactured && <span className="o-calc-badge" data-badge="manufactured">{t('editor.manufactured')}</span>}
    </span>
  );
  const missing = l.costMissing && (
    <span className="o-calc-missing">
      <span className="o-calc-dot" aria-hidden="true" />
      {t(l.itemId ? 'editor.costMissing' : 'editor.priceMissing')}
    </span>
  );
  const costEditor = e.canPrice && l.kind !== 'percent' && (
    <>
      <CommitInput
        value={l.unitCostCentimes === null ? '' : (l.unitCostCentimes / 100).toFixed(2).replace('.', ',')}
        numeric
        label={t('cols.unitCost')}
        disabled={ro}
        priceField
        className={l.costMissing ? 'o-calc-input--missing' : undefined}
        onCommit={(v) => {
          if (v.trim() === '') return s.costs([{ lineId: l.id, unitCostCentimes: null }]);
          const c = centimesOf(v);
          if (c === null) {
            setBad(true);
            return false;
          }
          setBad(false);
          return s.costs([{ lineId: l.id, unitCostCentimes: c, costSource: 'typed' }]);
        }}
      />
      {basisNote && <span className="o-calc-help">{basisNote}</span>}
    </>
  );
  const extras = (
    <>
      {e.canPrice && !ro && l.kind === 'material' && <FactoryCost e={e} line={l} />}
      {e.canPrice && !ro && l.itemId && <OwnLineHint e={e} l={l} lang={lang} />}
    </>
  );
  const pickers = (
    <>
      {open === 'item' && <ItemPicker e={e} l={l} lang={lang} onDone={() => setOpen(null)} />}
      {open === 'purchase' && <PurchasePicker e={e} l={l} lang={lang} onDone={() => setOpen(null)} />}
      <Refusal code={s.refusal} />
    </>
  );

  if (phone) {
    const boxesOpen = editing || bad;
    return (
      <li className="o-calc-lc" id={`calc-line-${l.id}`} data-state={l.state} data-missing={l.costMissing || undefined}>
        <div className="o-calc-lc__top">
          <span className="o-calc-kind__pic" data-kind={l.kind}><KindIcon kind={l.kind} /></span>
          <span className="o-calc-lc__name">
            <span className="o-calc-lc__label">{l.label}</span>
            <span className="o-calc-kind o-sr-only">{kindWord}</span>
          </span>
          {menu}
        </div>
        {l.state !== 'error' && (
          <div className="o-calc-lc__figs">
            <span className="o-calc-fig o-calc-fig--big">
              <span className="o-calc-fig__label">{t('cols.qty')}</span>
              {l.kind === 'percent' ? <bdi dir="ltr">{e.canPrice && l.percentBp !== null ? cat(String(l.percentBp / 100).replace('.', ','), ' ', PCT) : '—'}</bdi> : resultView}
            </span>
            {e.canPrice && (
              <span className="o-calc-fig o-calc-fig--big">
                <span className="o-calc-fig__label">{t('cols.cost')}</span>
                <bdi dir="ltr">{money(l.costCentimes)}</bdi>
              </span>
            )}
          </div>
        )}
        {errorNote}
        <div className="o-calc-lc__tags">
          {chips}
          {missing}
          {!ro && (
            <button type="button" className="o-btn o-btn--secondary o-calc-lc__edit" aria-expanded={boxesOpen} onClick={() => setEditing(!boxesOpen)}>
              {t(boxesOpen ? 'editor.close' : l.costMissing && e.canPrice ? 'editor.setPrice' : 'editor.edit')}
            </button>
          )}
        </div>
        {boxesOpen && (
          <div className="o-calc-lc__boxes">
            <div className="o-calc-lc__box">{labelEditor}</div>
            <div className="o-calc-lc__box">
              <span className="o-calc-fig__label">{t('cols.qty')}</span>
              {qtyEditor}
            </div>
            {costEditor && (
              <div className="o-calc-lc__box">
                <span className="o-calc-fig__label">{t('cols.unitCost')}</span>
                {costEditor}
              </div>
            )}
            {badNote}
            {extras}
          </div>
        )}
        {pickers}
      </li>
    );
  }

  return (
    <div className="o-calc-line" role="row" id={`calc-line-${l.id}`} data-state={l.state} data-missing={l.costMissing || undefined}>
      <span role="cell" className="o-calc-line__label">
        <span className="o-calc-kind" data-kind={l.kind}>
          <span className="o-calc-kind__pic" data-kind={l.kind}><KindIcon kind={l.kind} /></span>
          <span className="o-sr-only">{kindWord}</span>
        </span>
        {labelEditor}
      </span>
      <span role="cell" className="o-calc-line__qty">
        {qtyEditor}
        {badNote}
        {/* the computed quantity only when it differs from the box (formula, waste, unused) */}
        {(l.state === 'inactive' || (l.state === 'active' && (l.qtyFormula || qtyShow(l.qty) !== qtyShow(l.qtyTyped)))) && <span className="o-calc-line__result">{resultView}</span>}
        {chips}
        {missing}
      </span>
      {e.canPrice && (
        <span role="cell" className="o-calc-line__cost">
          {costEditor}
        </span>
      )}
      {e.canPrice && (
        <span role="cell" className="o-calc-line__money">
          <bdi dir="ltr">{money(l.costCentimes)}</bdi>
          {l.priceCentimes !== null && <bdi dir="ltr">{money(l.priceCentimes)}</bdi>}
        </span>
      )}
      <span role="cell" className="o-calc-line__actions">{menu}</span>
      {errorNote && <span className="o-calc-line__error">{errorNote}</span>}
      {extras}
      {pickers}
    </div>
  );
}

/** « D'après vos données »: the newest purchase of this line's item (computed in SQL from the company's bills / orders). */
function OwnLineHint({ e, l, lang }: { e: CalcEstimate; l: CalcLine; lang: Lang }) {
  const { t } = useTranslation('calc');
  const perms = usePermissions();
  const s = useSave(e);
  const own = useOp(calcOwnHints, { id: e.id }, { enabled: perms.has('purchase_prices.view') });
  const h = own.data?.lines.find((x) => x.lineId === l.id);
  if (!h || (l.costBasis === 100 && l.unitCostCentimes === h.pricePer100Centimes)) return null;
  return (
    <p className="o-calc-hint o-calc-own">
      {t('editor.ownLabel')}{SP}
      {t('editor.ownLastPurchase', { price: money(Math.round(h.pricePer100Centimes / 100)), unit: unitText(l.unit, lang), supplier: h.supplierName ?? '—', date: dayText(h.docDate) })}{SP}
      <button type="button" className="o-btn o-btn--link" disabled={s.busy} onClick={() => void s.costs([{ lineId: l.id, unitCostCentimes: h.pricePer100Centimes, costBasis: 100, costSource: 'purchase_line', costSourceRef: h.sourceRef }])}>
        {t('editor.use')}
      </button>
    </p>
  );
}

function LibraryRowSelect({ e, l, lang }: { e: CalcEstimate; l: CalcLine; lang: Lang }) {
  const { t } = useTranslation('calc');
  const s = useSave(e);
  const rows = useOp(calcLibrariesRows, { key: l.libraryKey!, family: null });
  if (!rows.data) return null;
  return (
    <select className="o-field__input" aria-label={t('editor.libraryRow')} value={l.libraryRowId ?? ''} disabled={e.frozen} onChange={(x) => void s.line(l, { libraryRowId: x.target.value })}>
      {rows.data.map((r) => (
        <option key={r.id} value={r.id}>
          {r.code === r.labelFr ? r.code : lang === 'ar' ? r.labelAr : r.labelFr}
        </option>
      ))}
    </select>
  );
}

/** The company's own stock items: search on name / code / barcode, most used first; the cost only with calc.price. */
function ItemPicker({ e, l, lang, onDone }: { e: CalcEstimate; l: CalcLine; lang: Lang; onDone: () => void }) {
  const { t } = useTranslation('calc');
  const s = useSave(e);
  const [text, setText] = useState('');
  const items = useOp(calcItems, { search: text.trim().slice(0, 64), limit: 30 });
  const id = useId();
  return (
    <div className="o-calc-picker" role="dialog" aria-labelledby={id}>
      <h4 id={id}>{t('editor.pickItem')}</h4>
      <input className="o-field__input" type="search" aria-label={t('editor.searchItem')} placeholder={t('editor.searchItem')} value={text} onChange={(x) => setText(x.target.value)} />
      {items.isPending ? <Loading rows={2} /> : items.isError ? <PartError /> : items.data.length === 0 ? <p>{t('editor.noItem')}</p> : (
        <ul className="o-calc-options">
          {items.data.map((it) => (
            <li key={it.id}>
              <button type="button" className="o-calc-option" disabled={s.busy} onClick={async () => { if (await s.line(l, { itemId: it.id, label: it.name, unit: it.unitCode })) onDone(); }}>
                <span>{it.name}</span>
                <bdi dir="ltr" className="o-calc-help">{it.code}</bdi>
                {it.qtyOnHand !== null && <span className="o-calc-help">{t('editor.onHand', { qty: qtyShow(it.qtyOnHand), unit: unitText(it.unitCode, lang, it.qtyOnHand) })}</span>}
                {it.noValue && <span className="o-calc-missing">{t('editor.noValue')}</span>}
                {it.costPer100Centimes !== null && <bdi dir="ltr" className="o-calc-help">{t('editor.itemCost', { cost: money(Math.round(it.costPer100Centimes / 100)), unit: unitText(it.unitCode, lang) })}</bdi>}
              </button>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="o-btn" onClick={onDone}>{t('editor.close')}</button>
      <Refusal code={s.refusal} />
    </div>
  );
}

/** « Prix depuis mes achats »: the company's real purchase lines (bills first), newest first, and the quick choices. */
function PurchasePicker({ e, l, lang, onDone }: { e: CalcEstimate; l: CalcLine; lang: Lang; onDone: () => void }) {
  const { t } = useTranslation('calc');
  const s = useSave(e);
  const [days, setDays] = useState<30 | 90 | 365>(365);
  const [text, setText] = useState('');
  const pp = useOp(calcPurchasePrices, { lineId: l.id, itemId: null, search: text.trim().slice(0, 64), days });
  const id = useId();
  const take = async (per100: number, source: 'last_purchase' | 'cmup' | 'best_price' | 'purchase_line', ref: string | null) => {
    if (await s.costs([{ lineId: l.id, unitCostCentimes: per100, costBasis: 100, costSource: source, costSourceRef: ref }])) onDone();
  };
  return (
    <div className="o-calc-picker" role="dialog" aria-labelledby={id}>
      <h4 id={id}>{t('editor.fromPurchases')}</h4>
      {!l.itemId && <input className="o-field__input" type="search" aria-label={t('editor.searchPurchases')} placeholder={t('editor.searchPurchases')} value={text} onChange={(x) => setText(x.target.value)} />}
      {pp.isPending ? <Loading rows={2} /> : pp.isError ? <PartError /> : (
        <>
          <div className="o-calc-quick">
            {pp.data.lastPricePer100Centimes !== null && (
              <button type="button" className="o-btn" onClick={() => void take(pp.data.lastPricePer100Centimes!, 'last_purchase', l.itemId)}>
                {t('editor.lastPrice', { price: money(Math.round(pp.data.lastPricePer100Centimes / 100)) })}
              </button>
            )}
            {pp.data.cmupPer100Centimes !== null && (
              <button type="button" className="o-btn" onClick={() => void take(pp.data.cmupPer100Centimes!, 'cmup', l.itemId)}>
                {t('editor.cmup', { price: money(Math.round(pp.data.cmupPer100Centimes / 100)) })}
              </button>
            )}
            {pp.data.bestPricePer100Centimes !== null && (
              <button type="button" className="o-btn" onClick={() => void take(pp.data.bestPricePer100Centimes!, 'best_price', pp.data.bestPriceRef)}>
                {t('editor.bestPrice', { price: money(Math.round(pp.data.bestPricePer100Centimes / 100)) })}
              </button>
            )}
            <select className="o-field__input" aria-label={t('editor.period')} value={days} onChange={(x) => setDays(Number(x.target.value) as 30 | 90 | 365)}>
              {[30, 90, 365].map((d) => <option key={d} value={d}>{t('editor.days', { n: d })}</option>)}
            </select>
          </div>
          {pp.data.lines.length === 0 ? <p>{t('editor.noPurchase')}</p> : (
            <ul className="o-calc-options">
              {pp.data.lines.map((p) => (
                <li key={p.sourceRef}>
                  <button type="button" className="o-calc-option" disabled={p.linePricePer100Centimes === null && l.itemId !== null} onClick={() => void take(p.linePricePer100Centimes ?? p.unitPriceHtPer100Centimes, 'purchase_line', p.sourceRef)}>
                    <span>{p.supplierName ?? '—'}</span>
                    <bdi dir="ltr" className="o-calc-help">{p.docNumber ?? ''} {dayText(p.docDate)}</bdi>
                    <span className="o-calc-help">{p.description}</span>
                    <bdi dir="ltr">{t(pp.data.valuationBasis === 'ttc' ? 'editor.purchaseLineTtc' : 'editor.purchaseLine', { qty: qtyShow(p.qty), unit: unitText(p.unitCode, lang, p.qty), price: money(Math.round(p.unitPriceHtPer100Centimes / 100)) })}</bdi>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <PriceListPicker e={e} l={l} onDone={onDone} />
      <BasePicker e={e} l={l} lang={lang} onDone={onDone} />
      <button type="button" className="o-btn" onClick={onDone}>{t('editor.close')}</button>
      <Refusal code={s.refusal} />
    </div>
  );
}

/** The « Base de prix Mosaid » for a line: search by name / family; one tap uses a median of the same unit as its cost. */
function BasePicker({ e, l, lang, onDone }: { e: CalcEstimate; l: CalcLine; lang: Lang; onDone: () => void }) {
  const { t } = useTranslation('calc');
  const client = useApiClient();
  const s = useSave(e);
  const [text, setText] = useState(l.label.slice(0, 40));
  const [estimates, setEstimates] = useState(false);
  const ttcStock = useStockValuedTtc();
  const q = useOp(calcPriceBase, { search: text.trim().slice(0, 64), rateKeys: null, includeEstimates: estimates }, { enabled: text.trim().length >= 2 });
  const norm = (u: string | null) => ({ unité: 'u', unite: 'u', pièce: 'u', piece: 'u', m3: 'm³', m2: 'm²' } as Record<string, string>)[(u ?? '').trim().toLowerCase()] ?? (u ?? '').trim().toLowerCase();
  return (
    <div className="o-calc-base-picker">
      <h5>{t('base.name')}</h5>
      <input className="o-field__input" type="search" aria-label={t('base.search')} placeholder={t('base.search')} value={text} onChange={(x) => setText(x.target.value)} />
      <label className="o-calc-inline">
        <input type="checkbox" checked={estimates} onChange={(x) => setEstimates(x.target.checked)} /> {t('base.showEstimates')}
      </label>
      {estimates && <p className="o-calc-note" data-tone="warning">{t('base.estimatesWarning')}</p>}
      {q.isError && <PartError />}
      {(q.data ?? []).map((r) => (
        <BaseHint key={r.key} row={r} named={false}
          onUse={!ttcStock && r.tax !== 'ttc' && norm(r.unit) === norm(l.unit) ? async () => { if (await s.run(() => client.callOp(calcPriceBaseUseLine, { id: e.id, revision: e.revision, lineId: l.id, key: r.key }))) onDone(); } : undefined} />
      ))}
      {(q.data ?? []).some((r) => norm(r.unit) !== norm(l.unit)) && <p className="o-calc-help">{t('base.unitHelp', { unit: unitText(l.unit, lang) })}</p>}
    </div>
  );
}

/** A figure of the « Base de prix Mosaid »: range, unit, level (Données clients / Référence / Estimation), date; one tap to use. */
export function BaseHint({ row, onUse, useLabel, named = true }: { row: CalcPriceBaseRowT; onUse?: () => void; useLabel?: string; named?: boolean }) {
  const { t, i18n } = useTranslation('calc');
  const lang: Lang = i18n.language === 'ar' ? 'ar' : 'fr';
  const range = row.minCentimes !== null && row.maxCentimes !== null ? cat(money(row.minCentimes), ' – ', money(row.medianCentimes), ' – ', money(row.maxCentimes)) : money(row.medianCentimes);
  return (
    <p className="o-calc-hint o-calc-base" data-level={row.level}>
      {named && <>{t('base.name')}{SP}</>}
      <span className="o-calc-badge" data-badge={row.level}>{t(`base.levels.${row.level}`, { count: row.nOwners ?? 0 })}</span>{SP}
      {lang === 'ar' && row.labelAr ? row.labelAr : row.label}{SP}
      <bdi dir="ltr">{range}</bdi>{SP}
      {t('base.per', { unit: unitText(row.unit, lang), date: dayText(row.date) })}
      {row.tax === 'ttc' && <>{SP}{t('base.ttc')}</>}
      {row.source && <>{SP}{t('base.source', { source: row.source })}</>}
      {onUse && (
        <>
          {SP}
          <button type="button" className="o-btn o-btn--secondary o-calc-use" onClick={onUse}>{useLabel ?? t('editor.use')}</button>
        </>
      )}
    </p>
  );
}

/** Tarifs: the money rates the model asks; the company fills each once (Mosaid ships no price). */
function RatesStep({ e, lang }: { e: CalcEstimate; lang: Lang }) {
  const { t } = useTranslation('calc');
  const client = useApiClient();
  const s = useSave(e);
  const amounts = useOp(calcRatesAmounts, {});
  const names = useOp(calcRatesList, {});
  const ttcStock = useStockValuedTtc();
  const base = useOp(calcPriceBase, { search: '', rateKeys: e.rateKeys.length ? e.rateKeys : null, includeEstimates: false }, { enabled: e.rateKeys.length > 0 });
  if (e.rateKeys.length === 0) return null;
  if (amounts.isPending || names.isPending) return <Loading rows={2} />;
  if (amounts.isError) return <ErrorState error={amounts.error} onRetry={() => void amounts.refetch()} message={t('errors.loadPart')} />;
  const missingOnLines = e.lines.some((l) => l.rateKey && l.costMissing);
  return (
    <Panel id="calc-tarifs" title={t('steps.tarifs')}>
      {(base.data ?? []).length > 0 && <p className="o-calc-base-head">{t('base.hintsHead')}</p>}
      <ul className="o-calc-rates">
        {e.rateKeys.map((key) => {
          const a = amounts.data.find((r) => r.key === key);
          const line = e.lines.find((l) => l.rateKey === key);
          const labelText = a ? (lang === 'ar' ? a.labelAr : a.labelFr) : line?.label ?? key;
          const unit = a?.unit ?? line?.unit ?? 'u';
          return (
            <li key={key} className="o-calc-rate">
              {(base.data ?? []).filter((x) => x.rateKey === key).map((x) => (
                <BaseHint key={x.key} row={x} named={false} onUse={!ttcStock && x.rateCentimes !== null ? () => void s.run(() => client.callOp(calcPriceBaseUseRate, { key: x.key })) : undefined} />
              ))}
              <label className="o-field__label">
                {labelText} <span className="o-calc-help">{t('editor.perUnit', { unit: unitText(unit, lang) })}</span>
                <CommitInput
                  value={a ? (a.amountCentimes / 100).toFixed(2).replace('.', ',') : ''}
                  numeric
                  label={labelText}
                  onCommit={(v) => {
                    const c = centimesOf(v);
                    if (c !== null) void s.run(() => client.callOp(calcRatesSave, { key, kind: a?.kind ?? kindOf(line?.kind), labelFr: a?.labelFr ?? labelText, labelAr: a?.labelAr ?? labelText, unit, amountCentimes: c }));
                  }}
                />
              </label>
            </li>
          );
        })}
      </ul>
      {!e.frozen && (
        <button type="button" className={missingOnLines ? 'o-btn o-btn--primary o-calc-apply-rates' : 'o-btn o-btn--secondary o-calc-apply-rates'} disabled={s.busy} onClick={() => void s.run(() => client.callOp(calcApplyRates, { id: e.id, revision: e.revision }))}>
          {t('editor.applyRates')}
        </button>
      )}
      <Refusal code={s.refusal} />
    </Panel>
  );
}

const pctText = (bp: number | null) => (bp === null ? '—' : `${(bp / 100).toFixed(1).replace('.', ',')} %`);
const TONE_ICON = { success: '✔ ', warning: '⚠ ', danger: '✖ ' } as const;

/** « Calcul incomplet : 1 prix manquant, 2 lignes à corriger. » (only the parts that are not zero, real plurals). */
function useIncomplete(e: CalcEstimate): string | null {
  const { t } = useTranslation('calc');
  if (e.costsMissing === 0 && e.linesToFix === 0) return null;
  const parts = [
    ...(e.costsMissing > 0 ? [t('editor.incompleteMissing', { count: e.costsMissing })] : []),
    ...(e.linesToFix > 0 ? [t('editor.incompleteFix', { count: e.linesToFix })] : []),
  ];
  return t('editor.incomplete', { list: parts.join(t('editor.listSep')) });
}

/**
 * Résultat: the selling price very large, cost and margin under it with a traffic-light word, a margin slider and the
 * chips (10 / 20 / 30 % and the company's usual margin). Mode, exact rate, discount, wanted price, rounding and the
 * per-section table sit behind « Plus d'options ». Every figure comes from the server (the slider sends the rate on release).
 */
function Result({ e, lang, tools, quoteAction }: { e: CalcEstimate; lang: Lang; tools?: ReactNode; quoteAction?: ReactNode }) {
  const { t } = useTranslation('calc');
  const s = useSave(e);
  const sliderId = useId();
  const [slide, setSlide] = useState<number | null>(null);
  const cost = e.costCentimes ?? 0;
  // a seller has no estimate price while the calculation is not priced (0 % rate): their own wanted price, else « À chiffrer »
  const price = e.quoteHtCentimes ?? e.priceCentimes ?? e.targetHtCentimes ?? 0;
  const toPrice = !e.canPrice && e.quoteHtCentimes === null && e.priceCentimes === null && e.targetHtCentimes === null;
  const f = marginFigures(cost, price);
  const empty = isEmptyCalc(cost, price);
  // 1458: a seller (calc.price without costs.view) sees the sale price only: no cost, margin, rate or slider
  const showCost = e.canPrice;
  const tone = empty || !showCost ? 'neutral' : marginTone(f.marginBp, e.minMarginBp);
  const low = e.minMarginBp !== null && e.minMarginBp > 0 && (f.marginBp === null || f.marginBp < e.minMarginBp);
  const key = keyUnitValue(e, toPrice ? null : price);
  const perms = usePermissions();
  const own = useOp(calcOwnHints, { id: e.id }, { enabled: showCost && perms.has('purchase_prices.view') });
  const usual = own.data?.usualMarginBp ?? null;
  // the usual margin is a margin on the price; in mark-up mode it is shown converted (k = m / (1 - m))
  const usualRate = usual === null ? null : e.pricingMode === 'margin' ? usual : Math.round((usual * 10000) / (10000 - usual));
  const incomplete = useIncomplete(e);
  const shown = slide ?? (e.rateBp === null ? 0 : e.rateBp / 100);
  const max = sliderMax(e.pricingMode, e.rateBp);
  const commitSlide = () => {
    if (slide === null) return;
    const bp = Math.round(slide * 100);
    setSlide(null);
    if (bp !== e.rateBp) void s.price({ rateBp: bp });
  };
  const chips = [1000, 2000, 3000].map((bp) => ({ bp, usual: false }));
  if (usualRate !== null && !chips.some((c) => c.bp === usualRate)) chips.push({ bp: usualRate, usual: true });
  return (
    <Panel id="calc-resultat" title={t('steps.resultat')}>
      <div className="o-calc-bigprice" data-tone={tone}>
        <span className="o-calc-bigprice__label">{t(e.quoteHtCentimes !== null ? 'editor.quotePrice' : 'editor.salePrice')}</span>
        {toPrice ? <span className="o-calc-bigprice__value">{t('editor.toPrice')}</span> : <bdi dir="ltr" className="o-calc-bigprice__value">{money(price)}</bdi>}
        {key && (
          <>
            <span className="o-calc-bigprice__key">
              {t('editor.keyUnit', { unit: unitText(key.unit, lang) })} <bdi dir="ltr">{money(key.centimes)}</bdi>
            </span>
            <span className="o-calc-help">{t('editor.keyUnitRounding')}</span>
          </>
        )}
      </div>
      {showCost && <dl className="o-calc-figures o-calc-figures--small">
        <div><dt>{t('editor.cost')}</dt><dd><bdi dir="ltr">{money(cost)}</bdi></dd></div>
        <div data-tone={tone}><dt>{t('editor.margin')}</dt><dd><bdi dir="ltr">{cat(money(price - cost), ' · ', pctText(f.marginBp))}</bdi></dd></div>
      </dl>}
      {showCost && <p className="o-calc-light" data-tone={tone} role="status">
        {empty ? t('editor.light.empty') : cat(TONE_ICON[tone as 'success'], t(`editor.light.${tone as 'success'}`), low ? cat(' (', t('editor.lowMargin'), ')') : '')}
      </p>}
      {quoteAction}
      {showCost && !e.frozen && (
        <div className="o-calc-slider">
          <label htmlFor={sliderId} className="o-calc-slider__label">
            {t(e.pricingMode === 'margin' ? 'editor.marginRate' : 'editor.markupRate')}
            <bdi dir="ltr" className="o-calc-slider__value">{cat(String(shown).replace('.', ','), ' %')}</bdi>
          </label>
          <input
            id={sliderId}
            type="range"
            min={0}
            max={max}
            step={0.5}
            value={shown}
            dir="ltr"
            onChange={(x) => setSlide(Number(x.target.value))}
            onPointerUp={commitSlide}
            onKeyUp={commitSlide}
            onTouchEnd={commitSlide}
            onBlur={commitSlide}
          />
          <div className="o-calc-chips">
            {chips.map((c) => (
              <button key={c.bp} type="button" className="o-btn o-btn--secondary o-calc-chipbtn" aria-pressed={e.rateBp === c.bp} onClick={() => void s.price({ rateBp: c.bp })}>
                {c.usual ? <>{t('editor.usualChip')}{SP}<bdi dir="ltr">{pctText(c.bp)}</bdi></> : <bdi dir="ltr">{cat(c.bp / 100, ' %')}</bdi>}
              </button>
            ))}
          </div>
        </div>
      )}
      {incomplete && <p className="o-calc-note" data-tone="warning">{incomplete}</p>}
      {!e.frozen && e.minJobPriceCentimes !== null && price < e.minJobPriceCentimes && (
        <p className="o-calc-note" data-tone="warning">
          {t('editor.underMinimum', { min: money(e.minJobPriceCentimes) })}{SP}
          <button type="button" className="o-btn" onClick={() => void s.price({ targetHtCentimes: e.minJobPriceCentimes })}>{t('editor.applyMinimum')}</button>
        </p>
      )}
      <details className="o-calc-more">
        <summary>{t('editor.moreOptions')}</summary>
        <div className="o-calc-pricing">
          {showCost && <dl className="o-calc-figures o-calc-figures--small">
            <div><dt>{t('editor.markup')}</dt><dd><bdi dir="ltr">{pctText(f.markupBp)}</bdi></dd></div>
          </dl>}
          {!e.frozen && (
            <>
              {showCost && <fieldset>
                <legend>{t('editor.mode')}</legend>
                {(['margin', 'markup'] as const).map((m) => (
                  <label key={m} className="o-calc-inline">
                    <input type="radio" name={`mode-${e.id}`} checked={e.pricingMode === m} onChange={() => void s.price({ pricingMode: m })} /> {t(`editor.mode_${m}`)}
                  </label>
                ))}
              </fieldset>}
              {showCost && <label className="o-field__label">
                {t(e.pricingMode === 'margin' ? 'editor.marginRate' : 'editor.markupRate')}
                <span className="o-calc-suffix"><CommitInput value={e.rateBp === null ? '' : String(e.rateBp / 100).replace('.', ',')} numeric label={t('editor.rate')} onCommit={(v) => { const bp = bpOf(v); return bp !== null && s.price({ rateBp: bp }); }} /><span aria-hidden="true">{PCT}</span></span>
              </label>}
              <label className="o-field__label">
                {t('editor.discount')}
                <span className="o-calc-suffix"><CommitInput value={e.discountBp ? String(e.discountBp / 100).replace('.', ',') : ''} numeric label={t('editor.discount')} onCommit={(v) => { const bp = v.trim() === '' ? 0 : bpOf(v, 9900); return bp !== null && s.price({ discountBp: bp }); }} /><span aria-hidden="true">{PCT}</span></span>
              </label>
              <label className="o-field__label">
                {t('editor.target')}
                <CommitInput value={e.targetHtCentimes === null ? '' : (e.targetHtCentimes / 100).toFixed(2).replace('.', ',')} numeric label={t('editor.target')} onCommit={(v) => { if (v.trim() === '') return s.price({ targetHtCentimes: null }); const c = centimesOf(v); return c !== null && s.price({ targetHtCentimes: c }); }} />
              </label>
              <label className="o-field__label">
                {t('editor.rounding')}
                <select className="o-field__input" value={e.priceRounding} onChange={(x) => void s.price({ priceRounding: Number(x.target.value) as 0 | 100 | 1000 | 10000 })}>
                  {[0, 100, 1000, 10000].map((r) => <option key={r} value={r}>{r === 0 ? t('editor.noRounding') : t('editor.roundTo', { dh: r / 100 })}</option>)}
                </select>
              </label>
              <ul className="o-calc-secopts">
                {e.sections.map((sec) => (
                  <li key={sec.id}>
                    <span className="o-calc-secopts__title">{sec.title}</span>
                    {showCost && <label className="o-field__label">
                      {t('cols.rate')}
                      <span className="o-calc-suffix">
                        <CommitInput value={sec.rateBp === null ? '' : String(sec.rateBp / 100).replace('.', ',')} numeric label={t('cols.rate')} onCommit={(v) => { const bp = v.trim() === '' ? null : bpOf(v); return (bp !== null || v.trim() === '') && s.price({ sections: [{ sectionId: sec.id, rateBp: bp }] }); }} />
                        <span aria-hidden="true">{PCT}</span>
                      </span>
                    </label>}
                    <label className="o-field__label">
                      {t('cols.customerView')}
                      <select className="o-field__input" value={sec.customerMode} onChange={(x) => void s.price({ sections: [{ sectionId: sec.id, customerMode: x.target.value as 'detail' | 'one_line' | 'merged' }] })}>
                        {(['detail', 'one_line', 'merged'] as const).map((m) => <option key={m} value={m}>{t(`customerModes.${m}`)}</option>)}
                      </select>
                    </label>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
        {/* phone: Aléas / risque, « Et si… » and the versions are options too (the step stays short) */}
        {tools && <div className="o-calc-more__tools">{tools}</div>}
      </details>
      <Refusal code={s.refusal} />
    </Panel>
  );
}

/** The métreur's end of the road (architecture §7): « À chiffrer » sends the calculation to the owner (an activity). */
function AskPrice({ e }: { e: CalcEstimate }) {
  const { t, i18n } = useTranslation('calc');
  const client = useApiClient();
  const w = useCalcWrite();
  const [sent, setSent] = useState<null | 'sent' | 'already'>(null);
  const open = !e.frozen && e.state !== 'abandoned';
  const asked = sent !== null || e.priceAsked;
  return (
    <div className="o-calc-ask">
      <p className="o-calc-help">{t('editor.metreurNote')}</p>
      {open && asked && (
        <p className="o-calc-note" data-tone="success" role="status">
          {OK}{SP}{t(sent === 'already' ? 'editor.askedAlready' : 'editor.asked')}
        </p>
      )}
      {open && !asked && (
        <button
          type="button"
          className="o-btn o-btn--primary o-calc-big"
          disabled={w.busy}
          onClick={async () => {
            const r = await w.run(() => client.callOp(calcAskPrice, { clientEventId: crypto.randomUUID(), id: e.id, lang: i18n.language === 'ar' ? 'ar' : 'fr' }));
            if (r) setSent(r.alreadyAsked ? 'already' : 'sent');
          }}
        >
          <SendIcon />
          {t('editor.askPrice')}
        </button>
      )}
      <Refusal code={w.refusal} />
    </div>
  );
}

function QuoteStep({ e, lang, phone }: { e: CalcEstimate; lang: Lang; phone: boolean }) {
  const { t } = useTranslation('calc');
  const client = useApiClient();
  const navigate = useNavigate();
  const perms = usePermissions();
  const s = useSave(e);
  const canQuote = e.canSell && perms.has('sales.manage');
  const preview = useOp(calcQuotePreview, { id: e.id }, { enabled: e.canSell });
  const refresh = useOp(calcRefreshCosts, { id: e.id }, { enabled: e.canPrice && perms.has('purchase_prices.view') && !e.frozen });
  const [confirmLow, setConfirmLow] = useState(false);
  const [made, setMade] = useState<{ quoteId: string; updated: boolean } | null>(null);
  const [replace, setReplace] = useState<'ask' | 'replace' | 'keep'>(e.openQuoteIds.length > 0 ? 'ask' : 'keep');

  // read as the button is reached: the save of the figure just left is on its way and has not answered yet
  const failedBefore = useRef<number | null>(null);
  const reach = () => {
    failedBefore.current ??= failedSaves(e.id);
  };
  const leave = () => {
    failedBefore.current = null;
  };

  const [unsaved, setUnsaved] = useState(false);
  // said beside the button, and the cursor goes to the first field concerned
  const refuseUnsaved = () => {
    setUnsaved(true);
    const field = document.querySelector<HTMLInputElement>('[data-unsaved]');
    field?.closest('details')?.setAttribute('open', '');
    field?.focus();
  };

  async function make(confirm: boolean) {
    const since = failedBefore.current ?? failedSaves(e.id);
    failedBefore.current = null;
    setUnsaved(false);
    if (document.querySelector('[data-unsaved]')) return refuseUnsaved();
    let lost = false;
    // behind the saves still on their way (a figure left by this very click): the quote is made from what they saved
    const r = await s.run(async () => {
      let quoteId = '';
      await queueSave(e.id, e.revision, async (revision) => {
        // one of them failed: nothing is made from the older figures, the refusal stays on its field
        if (failedSaves(e.id) > since) {
          lost = true;
          return revision;
        }
        ({ quoteId } = e.quoteId
          ? await client.callOp(calcUpdateQuote, { id: e.id, revision, confirmLowMargin: confirm })
          : await client.callOp(calcToQuote, { clientEventId: crypto.randomUUID(), id: e.id, revision, confirmLowMargin: confirm, replaceQuoteId: replace === 'replace' ? e.openQuoteIds[0] ?? null : null, validUntil: null }));
        return revision;
      });
      return { quoteId };
    });
    if (lost) return refuseUnsaved();
    if (r?.quoteId) {
      setConfirmLow(false);
      setMade({ quoteId: r.quoteId, updated: e.quoteId !== null });
      if (e.origin === 'ventes' && !e.quoteId) navigate(`${QUOTE_PATH}/${r.quoteId}`);
    }
  }
  const p = preview.data;
  const lowAsked = s.refusal === 'calc_margin_low';
  const blocked = p !== undefined && p.blockers.length > 0;
  const toPriceBlock = p?.blockers.includes('to_price') ?? false;
  // Keep warnings, replacements and updates beside their full preview.
  const besidePrice = !!p && !blocked && !p.checks.length && !p.belowMinimumMargin &&
    !p.belowMinimumPrice && p.targetHtCentimes === null && !e.quoteId && !e.openQuoteIds.length;
  const makeAction = canQuote && !e.frozen && (!e.quoteId || e.quoteStatus === 'draft') && (
    <div className="o-calc-make">
      {!e.quoteId && e.openQuoteIds.length > 0 && (
        <fieldset className="o-calc-replace">
          <legend>{t('editor.replaceAsk')}</legend>
          <label className="o-calc-inline"><input type="radio" name={`rep-${e.id}`} checked={replace === 'replace'} onChange={() => setReplace('replace')} /> {t('editor.replace')}</label>
          <label className="o-calc-inline"><input type="radio" name={`rep-${e.id}`} checked={replace === 'keep'} onChange={() => setReplace('keep')} /> {t('editor.keepBoth')}</label>
        </fieldset>
      )}
      {(lowAsked || confirmLow) ? (
        <div className="o-calc-note" data-tone="warning">
          {t('editor.confirmLow')}{SP}
          <button type="button" className="o-btn o-btn--primary" disabled={s.busy} onClick={() => { setConfirmLow(true); void make(true); }}>{t('editor.confirm')}</button>
        </div>
      ) : (
        <>
          {/* once the quote is made, "open it" is the next step and the one solid button */}
          <button type="button" className={`o-btn ${made ? 'o-btn--secondary' : 'o-btn--primary'} o-calc-big`} disabled={s.busy || (replace === 'ask' && !e.quoteId) || blocked} onFocus={reach} onPointerDown={reach} onBlur={leave} onClick={() => void make(false)}>
            {t(e.quoteId ? 'editor.updateQuote' : 'editor.makeQuote')}
          </button>
          {unsaved && <p className="o-calc-note" data-tone="danger" role="alert">{NO}{t('editor.unsaved')}</p>}
          {blocked && p.blockers.every((b) => b === 'to_price') && <p className="o-calc-note" data-tone="danger" role="status">{NO}{t(`blockers.${p.blockers[0]}`, { defaultValue: t('blockers.other') })}</p>}
        </>
      )}
    </div>
  );
  const success = made && (
    <div className="o-calc-note o-calc-done" data-tone="success" role="status">
      <strong>{t(made.updated ? 'editor.quoteUpdated' : 'editor.quoteMade')}</strong>{SP}
      <Link to={`${QUOTE_PATH}/${made.quoteId}`} className="o-btn o-btn--primary">{t('editor.openQuoteBtn')}</Link>
    </div>
  );
  const refusal = lowAsked && confirmLow ? <p className="o-calc-note" data-tone="danger">{t('errors.ownerOnly')}</p> : <Refusal code={s.refusal === 'calc_margin_low' ? null : s.refusal} />;
  const quotePanel = (
    <Panel id="calc-devis" title={t('steps.devis')}>
      {phone && <CustomerBox e={e} />}
      {phone && besidePrice && makeAction}
      {(!e.canSell || toPriceBlock) && <AskPrice e={e} />}
      {e.canSell && preview.isPending && <Loading rows={2} />}
      {e.canSell && preview.isError && <ErrorState error={preview.error} onRetry={() => void preview.refetch()} message={t('errors.loadPart')} />}
      {p && (
        <>
          <ul className="o-calc-quote-lines">
            {p.lines.map((x) => (
              <li key={x.position}>
                <span>{x.description}</span>
                <span className="o-calc-quote-lines__qty">
                  <bdi dir="ltr">{qtyShow(x.qty)}</bdi>{x.unitCode ? cat(' ', unitText(x.unitCode, lang, x.qty)) : ''}{TIMES}
                  <bdi dir="ltr">{cat(money(x.listUnitPriceCentimes), x.discountBp > 0 ? cat(' −', x.discountBp / 100, ' %') : '')}</bdi>
                </span>
                <bdi dir="ltr" className="o-calc-quote-lines__ht">{money(x.htCentimes)}</bdi>
              </li>
            ))}
          </ul>
          <dl className="o-calc-figures">
            <div className="o-calc-figures__price"><dt>{t('editor.ht')}</dt><dd><bdi dir="ltr">{money(p.htCentimes)}</bdi></dd></div>
            {p.vatCentimes !== null && <div><dt>{t('editor.vat')}</dt><dd><bdi dir="ltr">{money(p.vatCentimes)}</bdi></dd></div>}
            {p.ttcCentimes !== null && <div><dt>{t('editor.ttc')}</dt><dd><bdi dir="ltr">{money(p.ttcCentimes)}</bdi></dd></div>}
          </dl>
          {p.targetHtCentimes !== null && p.targetHtCentimes !== p.htCentimes && (
            <p className="o-calc-note" data-tone="info">
              {t('editor.achievable', { asked: money(p.targetHtCentimes), got: money(p.htCentimes) })}{SP}
              <button type="button" className="o-btn" onClick={() => void s.price({ customerQtyFrom: null, customerUnit: 'forfait', sections: e.sections.filter((x) => x.customerQtyFrom).map((x) => ({ sectionId: x.id, customerQtyFrom: null, customerUnit: 'forfait' })) })}>
                {t('editor.exactForfait')}
              </button>
            </p>
          )}
          {!p.exact && <p className="o-calc-help">{t('editor.notExact')}</p>}
          {p.belowMinimumMargin && <p className="o-calc-note" data-tone="danger">{WARN}{t('editor.lowMarginQuote')}</p>}
          {(p.checks.length > 0 || p.blockers.filter((b) => b !== 'to_price').length > 0) && (
            <div className="o-calc-checks" role="region" aria-label={t('editor.checks')}>
              <h3>{t('editor.checks')}</h3>
              <ul>
                {p.blockers.filter((b) => b !== 'to_price' && !(b === 'lines_to_fix' && p.checks.some((c) => c.code === 'line_to_fix')) && !(b === 'costs_missing' && p.checks.some((c) => c.code === 'cost_missing' || c.code === 'unpriced'))).map((b) => <li key={b} data-tone="danger">{NO}{t(`blockers.${b}`, { defaultValue: t('blockers.other') })}</li>)}
                {p.checks.map((c, i) => {
                  const line = c.lineId ? e.lines.find((l) => l.id === c.lineId) : undefined;
                  const what = line?.errorCode === 'missing_input' ? t('editor.missingValue') : t(`checks.${c.code}` as 'checks.unpriced');
                  return (
                  <li key={`${c.code}-${i}`} data-tone="warning">
                    {WARN}
                    {!c.lineId && what}
                    {c.lineId && (
                      <a
                        href={`#calc-line-${c.lineId}`}
                        onClick={(ev) => {
                          ev.preventDefault();
                          const id = c.lineId!;
                          document.getElementById(`calc-line-${id}`)?.scrollIntoView?.({ block: 'center' });
                          pendingPriceFocus = id;
                          window.dispatchEvent(new Event(FOCUS_PRICE));
                        }}
                      >
                        {line?.label ?? ''}
                      </a>
                    )}
                    {c.lineId && cat(t('editor.checkSep'), what)}
                  </li>
                  );
                })}
              </ul>
            </div>
          )}
        </>
      )}
      {refresh.data && refresh.data.length > 0 && (
        <div className="o-calc-newprices" role="region" aria-labelledby={`newprices-${e.id}`}>
          <h3 id={`newprices-${e.id}`}>{t('editor.newPrices')}</h3>
          <ul>
            {refresh.data.map((d) => (
              <li key={d.lineId}>
                <span className="o-calc-newprices__label">{d.label}</span>
                <bdi dir="ltr" className="o-calc-newprices__fig">{cat(money(d.oldUnitCostCentimes), ' → ', money(d.newUnitCostCentimes))}</bdi>
                <button type="button" className="o-btn o-btn--secondary" onClick={() => void s.costs([{ lineId: d.lineId, unitCostCentimes: d.newUnitCostCentimes, costSource: d.source, costSourceRef: d.sourceRef }])}>{t('editor.apply')}</button>
              </li>
            ))}
          </ul>
          <button type="button" className="o-btn o-btn--secondary" onClick={() => void s.costs(refresh.data!.map((d) => ({ lineId: d.lineId, unitCostCentimes: d.newUnitCostCentimes, costSource: d.source, costSourceRef: d.sourceRef })))}>{t('editor.applyAll')}</button>
        </div>
      )}
      {phone && success}
      {e.quoteOutOfDate && <p className="o-calc-note" data-tone="warning" role="status">{t('editor.quoteOutOfDate')}</p>}
      {e.quoteId && (
        <p>
          <Link to={`${QUOTE_PATH}/${e.quoteId}`} className="o-btn">{t('editor.openQuote', { number: e.quoteNumber ?? t('editor.draftQuote') })}</Link>
        </p>
      )}
      <CalcPdfActions estimateId={e.id} hasQuote={e.quoteId !== null} canPrice={e.canPrice} />
      {!besidePrice && makeAction}
      {(phone || !besidePrice) && refusal}
    </Panel>
  );
  if (phone) return quotePanel;
  return (
    <>
      {e.canSell && <Result e={e} lang={lang} quoteAction={<>{success}{besidePrice && <>{makeAction}{refusal}</>}</>} />}
      {e.canPrice && <RatesStep e={e} lang={lang} />}
      {quotePanel}
    </>
  );
}
