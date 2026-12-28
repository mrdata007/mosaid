// Calculateur › Mosaid IA (phase 4a; contract ops/calc-ai.ts, api/src/ai/calc-routes.ts). Three helps on the home page:
//   « Décrire le travail »      a short text -> a model + the answers (quantities) + a title. Since the front door
//                               (2026-12-14) it is the home's first box, always open; the two others are secondary entries
//                               under it, next to « Nouveau devis à la main » (page.tsx hands that one in).
//   « Lire un bordereau »       a tender's lines -> groups and lines (label, unit, quantity)
//   « Lire une liste de prix »  a supplier's PDF / photo -> the PRINTED price per row (calc.templates only)
// Mosaid IA proposes, the person decides, line by line: every proposal is a list of checkboxes. Nothing is applied until the
// button: the kept lines go through the ordinary calc.create / calc.save (or calc_ai.accept_prices for a price list) as the
// person, with every rule of those writers. A proposal has no price of its own (D14): the one price shown is the supplier's
// printed one, next to the old one of that supplier's lists, and the person may correct it before keeping the row.
// Every text from the model is drawn as plain text (React escapes it): it comes from outside files.
import {
  bordereauPatch,
  calcAiAcceptPrices,
  calcAiState,
  calcAiDecide,
  calcAiDrafts,
  calcAiOldPrices,
  calcAiReject,
  calcCreate,
  calcGet,
  calcHome,
  calcSave,
  CalcAiRunAnswer,
  driveDocumentsGet,
  driveDocumentsList,
  moroccoDay,
  suggestPatch,
  tenderLinesToCalc,
  tendersList,
  type CalcAiDraft,
  type OpInput,
} from '@erp/contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { request } from '../../api/client';
import { ApiFailure } from '../../api/errors';
import { apiBase } from '../../api/transport';
import { useApiClient, useOp } from '../../api/query';
import { useSession } from '../../auth/session';
import { badDateIn } from '../../lib/bad-date';
import { useAiGate } from '../../terms/ai-gate';
import { DateInput } from '../../views/form/DateInput';
import { InvoiceIcon, MosaidMark, PencilIcon, PictureIcon } from '../../views/icons';
import { Loading } from '../../views/states/states';
import { fileUrl } from '../documents/logic';
import { money, useCalcWrite } from './ui';
import './ai-help.css';

type Help = 'suggest' | 'bordereau' | 'prices';
/** The revision of a calculation right after calc.create (calc_estimates.revision defaults to 1; the writer bumps it on every save). */
export const CREATED_REVISION = 1;
const ERROR_KEY = {
  vat_missing: 'ai.errors.vat_missing',
  ai_disabled: 'ai.errors.ai_disabled', ai_budget_exceeded: 'ai.errors.ai_budget_exceeded', ai_unavailable: 'ai.errors.ai_unavailable',
  pack_off: 'ai.errors.pack_off', plan_upgrade_required: 'ai.errors.plan_upgrade_required', ai_data_not_accepted: 'ai.errors.ai_data_not_accepted',
  forbidden_role: 'ai.errors.forbidden_role', not_found: 'ai.errors.not_found', invalid_input: 'ai.errors.invalid_input',
  stale: 'ai.errors.stale',
  empty_document: 'ai.errors.empty_document', too_many: 'ai.errors.too_many', invalid_quantity: 'ai.errors.invalid_quantity', plan_module_locked: 'ai.errors.plan_upgrade_required', calc_frozen: 'ai.errors.calc_frozen', generic: 'ai.errors.generic',
} as const;
const FAILURE_KEY = {
  bad_answer: 'ai.failure.bad_answer', document_unreadable: 'ai.failure.document_unreadable', too_large: 'ai.failure.too_large',
  model_error: 'ai.failure.model_error', model_timeout: 'ai.failure.model_timeout', model_refused: 'ai.failure.model_refused',
  finish_error: 'ai.failure.finish_error', other: 'ai.failure.other',
} as const;
const errorKey = (code: string) => (code in ERROR_KEY ? ERROR_KEY[code as keyof typeof ERROR_KEY] : ERROR_KEY.generic);
const failureKey = (code: string) => (code in FAILURE_KEY ? FAILURE_KEY[code as keyof typeof FAILURE_KEY] : FAILURE_KEY.other);

/** "68,50" / "68.5" -> 6850 centimes; anything else null (a typed price: nothing is rewritten while typing). */
export function dhToCentimes(text: string): number | null {
  const s = text.replace(/[\s  ]/g, '').replace(',', '.');
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}

/** useCalcWrite, plus the proposals read again (its own refresh only knows the calc.* reads). */
function useAiWrite() {
  const w = useCalcWrite();
  const queries = useQueryClient();
  const run = async <T,>(fn: () => Promise<T>): Promise<T | null> => {
    const r = await w.run(fn);
    await queries.invalidateQueries({ queryKey: [calcAiDrafts.name] });
    await queries.invalidateQueries({ queryKey: [calcAiOldPrices.name] });
    return r;
  };
  return { ...w, run };
}

function useErrorText() {
  const { t } = useTranslation('calc');
  return (e: unknown): string => {
    return t(errorKey(e instanceof ApiFailure ? e.code : 'generic'));
  };
}

/** « Nouveau devis à la main »: today's manual creation (the model choice), handed in by the home (page.tsx). */
export interface CalcManual {
  open: boolean;
  onToggle: () => void;
  /** The page header holds « Nouveau » (a computer): no big button here, and beside the box it stays a quiet entry. */
  inHeader?: boolean;
}

/**
 * Run answers that say Mosaid IA will not help for a while. calc_ai.state cannot know them before a click (no api change), so the
 * first answer is remembered for this session and this month: kept in the query cache (cleared on sign-out and on a company
 * change, never in browser storage), and forgotten after a successful run. It only demotes the box (the manual button becomes
 * primary, one polite line): the box stays usable, the next click is the real check (the limit may have been raised since).
 */
export const SESSION_CODES = ['ai_budget_exceeded', 'ai_unavailable', 'ai_data_not_accepted'] as const;
type SessionCode = (typeof SESSION_CODES)[number];
const isSessionCode = (c: string | null): c is SessionCode => c !== null && (SESSION_CODES as readonly string[]).includes(c);
const DOOR_KEY = ['calc_ai.door'] as const;
type DoorMemo = { code: SessionCode; month: string } | null;
const thisMonth = () => moroccoDay().slice(0, 7);
function useDoorMemo(): [SessionCode | null, (code: SessionCode | null) => void] {
  const queries = useQueryClient();
  // the query only holds what was set: a refresh of every query gives back the same value
  const q = useQuery({ queryKey: DOOR_KEY, queryFn: () => queries.getQueryData<DoorMemo>(DOOR_KEY) ?? null, initialData: null as DoorMemo, staleTime: Infinity, gcTime: Infinity });
  const month = thisMonth();
  const code = q.data && q.data.month === month ? q.data.code : null;
  return [code, (c) => queries.setQueryData<DoorMemo>(DOOR_KEY, c ? { code: c, month } : null)];
}

function subscribeOnline(cb: () => void) {
  window.addEventListener('online', cb);
  window.addEventListener('offline', cb);
  return () => {
    window.removeEventListener('online', cb);
    window.removeEventListener('offline', cb);
  };
}
/** The browser's own idea of the connection (no request): false only when it is sure there is none. */
export function useOnline(): boolean {
  return useSyncExternalStore(subscribeOnline, () => navigator.onLine !== false, () => true);
}

/** No network: a wave with a slash (drawn here, 16-unit grid like views/icons.tsx). */
function OfflineIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false" className={className}>
      <path fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" d="M1.5 6a9.5 9.5 0 0 1 13 0M4 8.8a6 6 0 0 1 8 0M6.4 11.4a2.6 2.6 0 0 1 3.2 0M2 2l12 12" />
    </svg>
  );
}

/**
 * The home's front door. Where calc_ai.state offers « Décrire le travail »: one box « Décrivez le travail » first (that help,
 * always open), the other helps this person has under it as secondary entries, then « Nouveau devis à la main » (secondary).
 * Where it does not (the calc_lines switch is off by default, or the role): no box, « Nouveau devis à la main » is the big primary
 * action with one quiet line under it. A run refused for the month / the session (limit, no model, conditions not accepted), a
 * failed run or no connection: one line under the box and the manual button becomes primary. Proposals waiting come after.
 */
export function CalcAiHelp({ manual, children }: { manual?: CalcManual; children?: ReactNode }) {
  const { t } = useTranslation('calc');
  const online = useOnline();
  const [help, setHelp] = useState<'bordereau' | 'prices' | null>(null);
  const [failed, setFailed] = useState(false);
  const [memo, setMemo] = useDoorMemo();
  const state = useOp(calcAiState, {});
  const drafts = useOp(calcAiDrafts, { status: 'proposed' });
  const box = state.isPending ? 'pending' : state.isError || !state.data?.suggest ? 'none' : 'box';
  const aiFirst = box === 'box' && online && memo === null && !failed;
  // the other helps only where ON and allowed for this person (calc_ai.state), and with a connection
  const more = (['bordereau', 'prices'] as const).filter((h) => state.data?.[h] === true && online);
  const waiting = drafts.data?.length ?? 0;

  const manualButton = manual && !(manual.inHeader && box === 'none') && (
    <button
      type="button"
      className={`o-btn ${aiFirst || box === 'pending' || manual.inHeader ? 'o-btn--secondary o-calc-door__entry' : 'o-btn--primary o-calc-big'} o-calc-door__manual`}
      aria-expanded={manual.open}
      onClick={manual.onToggle}
    >
      <PencilIcon className="o-calc-door__icon" />
      <span>{t(box === 'none' ? 'createQuote' : 'home.manual')}</span>
    </button>
  );
  const entries = more.length > 0 && (
    <div className="o-calc-door__more" role="group" aria-label={t('door.more')}>
      {more.map((h) => (
        <button key={h} type="button" className="o-btn o-btn--secondary o-calc-door__entry" aria-pressed={help === h} onClick={() => setHelp(help === h ? null : h)}>
          {h === 'bordereau' ? <PictureIcon className="o-calc-door__icon" /> : <InvoiceIcon className="o-calc-door__icon" />}
          <span>{t(`ai.helps.${h}`)}</span>
        </button>
      ))}
    </div>
  );

  return (
    <section className="o-calc-ai o-calc-door" aria-labelledby="calc-ai-title" data-door={box} data-ai-first={aiFirst || undefined}>
      {box === 'none' ? (
        <>
          <h2 id="calc-ai-title" className="o-sr-only">
            {t('door.startTitle')}
          </h2>
          {manualButton}
          {!state.isError && (
            <p className="o-calc-door__quiet">
              <MosaidMark className="o-calc-door__icon" />
              <span>{t('door.off')}</span>
            </p>
          )}
        </>
      ) : (
        <div className="o-calc-door__box">
          <h2 id="calc-ai-title" className="o-calc-door__title">
            <MosaidMark className="o-calc-door__mark" />
            {/* the heading's words are the field's label (a real <label for>): one name, said once */}
            {box === 'box' ? <label htmlFor="calc-door-text">{t('door.title')}</label> : <span>{t('door.title')}</span>}
          </h2>
          {box === 'pending' ? (
            <Loading rows={3} />
          ) : (
            <>
              <p className="o-calc-ai__intro" id="calc-ai-intro">
                {t('door.help')}
              </p>
              <Runner
                help="suggest"
                door
                primary={aiFirst}
                disabled={!online}
                onDone={() => {
                  setFailed(false);
                  setMemo(null);
                }}
                onFailed={(code) => {
                  if (isSessionCode(code)) setMemo(code);
                  else setFailed(code !== null);
                }}
              />
              {!online ? (
                <p role="status" className="o-calc-door__why">
                  <OfflineIcon className="o-calc-door__icon" />
                  <span>{t('door.offline')}</span>
                </p>
              ) : (
                memo !== null && (
                  <p role="status" className="o-calc-door__why" data-why={memo}>
                    <MosaidMark className="o-calc-door__icon" />
                    <span>{t(errorKey(memo))}</span>
                  </p>
                )
              )}
            </>
          )}
        </div>
      )}
      {entries}
      {box !== 'none' && manualButton}
      {children}
      {help && more.includes(help) && <Runner help={help} onDone={() => setHelp(null)} />}
      {waiting > 0 && (
        <>
          <h3 className="o-calc-ai__sub">{t('ai.proposals')}</h3>
          <ul className="o-calc-ai__list">
            {drafts.data!.map((d) => (
              <li key={d.id}>
                <Proposal draft={d} />
              </li>
            ))}
          </ul>
        </>
      )}
      {drafts.isError && (
        <p className="o-calc-note" role="alert" data-tone="error">
          {t('errors.loadReload')}
        </p>
      )}
    </section>
  );
}

// ---- running a help --------------------------------------------------------------------------------------------------

const qtyUnit = (qty: string, unit: string | null): string => [qty, unit ?? ''].join(' ').trim();
const tenderLabel = (r: { reference: string; object: string }): string => [r.reference, r.object].join(' — ');
const rowLabel = (r: { designation: string; unit: string | null }): string => (r.unit ? `${r.designation} (${r.unit})` : r.designation);
const docsInput: OpInput<typeof driveDocumentsList> = { filters: [], groupBy: null, groupKey: null, search: null, sort: { field: 'updated', dir: 'desc' }, offset: 0, limit: 60, folderId: null, tagIds: [], linked: null, docType: null, anyVaultType: false };
const tendersInput: OpInput<typeof tendersList> = { filters: ['open'], groupBy: null, groupKey: null, search: null, sort: { field: 'deadline', dir: 'asc' }, offset: 0, limit: 50 };

/**
 * One help's form and run. `door`: the « Décrivez le travail » box of the home (no own label: the box's title names the field).
 * `onFailed`: the refusal code (or 'echec') after a run that brought nothing, null when a new run starts.
 */
function Runner({
  help,
  onDone,
  door = false,
  primary = true,
  disabled = false,
  onFailed,
}: {
  help: Help;
  onDone: () => void;
  door?: boolean;
  primary?: boolean;
  /** door only: the field and its button are greyed (no connection); the typed text stays */
  disabled?: boolean;
  onFailed?: (code: string | null) => void;
}) {
  const { t } = useTranslation('calc');
  const { transport } = useSession();
  const queries = useQueryClient();
  const client = useApiClient();
  const guard = useAiGate();
  const errorText = useErrorText();
  const [text, setText] = useState('');
  const [tender, setTender] = useState('');
  const [from, setFrom] = useState('1');
  const [doc, setDoc] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // one event per user action, kept on a retry (a lost answer replays the same run, nothing is paid twice)
  const event = useRef<{ key: string; id: string } | null>(null);
  const tenders = useOp(tendersList, tendersInput, { enabled: help === 'bordereau' });
  const docs = useOp(driveDocumentsList, docsInput, { enabled: help === 'prices' });
  const pictures = (docs.data?.rows ?? []).filter((d) => d.trashedAt === null && ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'].includes(d.mime));
  const fromN = Math.max(0, Number.parseInt(from, 10) - 1);
  const ready = help === 'suggest' ? text.trim().length >= 3 : help === 'bordereau' ? tender !== '' && Number.isFinite(fromN) : doc !== '';

  const body = (clientEventId: string) =>
    help === 'suggest'
      ? { clientEventId, task: 'suggest' as const, description: text.trim() }
      : help === 'bordereau'
        ? { clientEventId, task: 'bordereau' as const, tenderId: tender, from: fromN }
        : { clientEventId, task: 'prices' as const, documentId: doc };
  const run = () =>
    guard(async () => {
      if (busy || !ready || disabled) return;
      const key = JSON.stringify([help, text.trim(), tender, fromN, doc]);
      if (event.current?.key !== key) event.current = { key, id: crypto.randomUUID() };
      setBusy(true);
      setError(null);
      setFailure(null);
      onFailed?.(null);
      try {
        // « Lire un bordereau » builds on the calculation linked to the tender: made first, with no model and for free (or found again)
        // Only the owner may make it: anyone else goes on to the run, which answers not_found while no calculation is linked.
        if (help === 'bordereau') {
          try {
            await client.callOp(tenderLinesToCalc, { tenderId: tender });
          } catch (e) {
            if (!(e instanceof ApiFailure && e.code === 'forbidden_role')) throw e;
          }
        }
        const a = await request(() => transport.post('/v1/ai/calc-run', body(event.current!.id)), CalcAiRunAnswer, false);
        await queries.invalidateQueries({ queryKey: [calcAiDrafts.name] });
        // a finished run (proposal or failure) is never replayed by a retry: the next click is a new run, a new call
        if (a.status !== 'en_cours') event.current = null;
        if (a.status === 'propose') {
          if (door) setText('');
          onDone();
        } else {
          setFailure(a.status === 'en_cours' ? 'en_cours' : (a.errorCode ?? 'other'));
          if (a.status !== 'en_cours') onFailed?.('echec');
        }
      } catch (e) {
        setError(e);
        onFailed?.(e instanceof ApiFailure ? e.code : 'generic');
      } finally {
        setBusy(false);
      }
    });

  return (
    <div className={door ? 'o-calc-ai__run o-calc-door__run' : 'o-calc-ai__run'}>
      {help === 'suggest' &&
        (door ? (
          <textarea
            id="calc-door-text"
            className="o-calc-door__text"
            aria-describedby="calc-ai-intro"
            value={text}
            maxLength={500}
            rows={3}
            placeholder={t('ai.suggest.placeholder')}
            disabled={busy || disabled}
            onChange={(e) => setText(e.target.value)}
          />
        ) : (
          <label className="o-calc-ai__field">
            <span>{t('ai.suggest.label')}</span>
            <textarea value={text} maxLength={500} rows={3} placeholder={t('ai.suggest.placeholder')} disabled={busy} onChange={(e) => setText(e.target.value)} />
          </label>
        ))}
      {help === 'bordereau' && (
        <>
          <label className="o-calc-ai__field">
            <span>{t('ai.bordereau.tender')}</span>
            <select value={tender} disabled={busy || tenders.isPending} onChange={(e) => setTender(e.target.value)}>
              <option value="">{t('ai.pick')}</option>
              {(tenders.data?.rows ?? []).map((r) => (
                <option key={r.id} value={r.id}>
                  {tenderLabel(r)}
                </option>
              ))}
            </select>
          </label>
          <p className="o-calc-ai__none">{t('ai.bordereau.help')}</p>
          {tenders.isError && <p role="alert">{t('errors.loadReload')}</p>}
          {tenders.data && tenders.data.rows.length === 0 && <p className="o-calc-ai__none">{t('ai.bordereau.none')}</p>}
          <label className="o-calc-ai__field">
            <span>{t('ai.bordereau.from')}</span>
            <input type="number" min={1} step={200} inputMode="numeric" value={from} disabled={busy} onChange={(e) => setFrom(e.target.value)} dir="ltr" />
          </label>
        </>
      )}
      {help === 'prices' && (
        <>
          <label className="o-calc-ai__field">
            <span>{t('ai.prices.doc')}</span>
            <select value={doc} disabled={busy || docs.isPending} onChange={(e) => setDoc(e.target.value)}>
              <option value="">{t('ai.pick')}</option>
              {pictures.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
          {docs.isError && <p role="alert">{t('errors.loadReload')}</p>}
          {docs.data && pictures.length === 0 && <p className="o-calc-ai__none">{t('ai.prices.none')}</p>}
        </>
      )}
      <button
        type="button"
        className={`o-btn ${primary ? 'o-btn--primary' : 'o-btn--secondary'}${door ? ' o-calc-door__go' : ''}`}
        disabled={busy || !ready || disabled}
        onClick={run}
      >
        {door && <MosaidMark className="o-calc-door__icon" />}
        {door ? <span>{t('door.go')}</span> : t(`ai.${help}.run`)}
      </button>
      {busy && (
        <p role="status" className="o-calc-ai__running">
          {t('ai.running')}
        </p>
      )}
      {error !== null && !(door && error instanceof ApiFailure && isSessionCode(error.code)) && (
        <p role="alert" className="o-calc-note" data-tone="error">
          {help === 'bordereau' && error instanceof ApiFailure && error.code === 'not_found' ? t('ai.errors.no_calc') : errorText(error)}
        </p>
      )}
      {failure === 'en_cours' && (
        <p role="status" className="o-calc-note" data-tone="info">
          {t('ai.stillRunning')}
        </p>
      )}
      {failure !== null && failure !== 'en_cours' && (
        <p role="alert" className="o-calc-note" data-tone="error">
          {t('ai.outcome.echec', { reason: t(failureKey(failure)) })}
        </p>
      )}
    </div>
  );
}

// ---- one proposal, line by line -------------------------------------------------------------------------------------------

function Flags({ flags }: { flags: string[] }) {
  const { t } = useTranslation('calc');
  return (
    <>
      {flags
        .filter((f) => f === 'consigne_suspecte' || f === 'tronque')
        .map((f) => (
          <p key={f} className="o-calc-note" data-tone="warn" role="status">
            {t(`ai.flags.${f}`)}
          </p>
        ))}
    </>
  );
}

function Proposal({ draft }: { draft: CalcAiDraft }) {
  const p = draft.payload;
  if (p.task === 'prices') return <PricesReview draft={draft} payload={p} />;
  if (p.task === 'bordereau') return <BordereauReview draft={draft} payload={p} />;
  return <LinesReview draft={draft} payload={p} />;
}

function Reject({ id, busy, onRun }: { id: string; busy: boolean; onRun: (fn: () => Promise<unknown>) => Promise<unknown> }) {
  const { t } = useTranslation('calc');
  const client = useApiClient();
  return (
    <button type="button" className="o-btn" disabled={busy} onClick={() => void onRun(() => client.callOp(calcAiReject, { id, reason: null }))}>
      {t('ai.reject')}
    </button>
  );
}

function useAll(n: number) {
  const [kept, setKept] = useState<boolean[]>(() => Array.from({ length: n }, () => true));
  return { kept, toggle: (i: number) => setKept((k) => k.map((v, j) => (j === i ? !v : v))), count: kept.filter(Boolean).length };
}

function LinesReview({ draft, payload }: { draft: CalcAiDraft; payload: Extract<CalcAiDraft['payload'], { task: 'suggest' }> }) {
  const { t, i18n } = useTranslation('calc');
  const client = useApiClient();
  const navigate = useNavigate();
  const write = useAiWrite();
  const errorText = useErrorText();
  const home = useOp(calcHome, {});
  const lang = i18n.language === 'ar' ? 'ar' : 'fr';
  const { kept, toggle, count } = useAll(payload.lines.length);
  const [error, setError] = useState<unknown>(null);
  const emptySuggest = payload.lines.length === 0;
  const tplName = home.data?.templates.find((x) => x.key === payload.templateKey)?.name[lang] ?? payload.templateKey;

  async function apply() {
    setError(null);
    const r = await write.run(async () => {
      // the draft's id is the creation's event: applying twice (a lost answer) gives the same calculation, not a second one
      const { id } = await client.callOp(calcCreate, {
        clientEventId: draft.id,
        templateKey: payload.templateKey,
        title: payload.title ?? undefined,
        customerId: null,
        origin: 'calculateur',
        fromQuoteId: null,
        lang,
      });
      const e = await client.callOp(calcGet, { id });
      // Only while the calculation is still as it was created: a second click after a lost answer must never replace what the
      // person typed since (the first save already happened). Then it only closes the proposal.
      const keptLines = payload.lines.filter((_, i) => kept[i]);
      if (e.revision === CREATED_REVISION && keptLines.length > 0) {
        await client.callOp(calcSave, { id, revision: e.revision, patch: suggestPatch(keptLines, payload.title) });
      }
      await client.callOp(calcAiDecide, { id: draft.id, resultId: id, accepted: count });
      return id;
    });
    if (r) void navigate(`/a/calculateur/calculs?id=${r}`);
    else setError(write.refusal ?? 'generic');
  }

  return (
    <article className="o-calc-ai__card">
      <h4>{t('ai.kinds.suggest', { name: tplName })}</h4>
      {payload.title && <p className="o-calc-ai__title">{payload.title}</p>}
      <Flags flags={payload.flags} />
      <ul className="o-calc-ai__lines">
        {payload.lines.map((l, i) => (
          <li key={i}>
            <label>
              <input type="checkbox" checked={kept[i] ?? false} onChange={() => toggle(i)} />
              <span className="o-calc-ai__label">{l.label}</span>
              <bdi dir="ltr" className="o-calc-ai__qty">
                {qtyUnit(l.qty, l.unit)}
              </bdi>
            </label>
          </li>
        ))}
      </ul>
      {emptySuggest ? <p className="o-calc-ai__count">{t('ai.emptySuggest')}</p> : <p className="o-calc-ai__count">{t('ai.kept', { n: count, count: payload.lines.length })}</p>}
      {error !== null && (
        <p role="alert" className="o-calc-note" data-tone="error">
          {typeof error === 'string' ? t(errorKey(error)) : errorText(error)}
        </p>
      )}
      <div className="o-calc-ai__actions">
        <button type="button" className="o-btn o-btn--primary" disabled={write.busy || (count === 0 && !emptySuggest)} onClick={() => void apply()}>
          {emptySuggest ? t('ai.useModel') : t('ai.apply')}
        </button>
        <Reject id={draft.id} busy={write.busy} onRun={write.run} />
      </div>
    </article>
  );
}

/**
 * « Lire un bordereau »: the proposal is about the SECTIONS of the calculation already linked to the tender (no line is made here).
 * Each line shows the section's title now and the label proposed, its group, and a guessed quantity « à vérifier » where the tender
 * printed none. The kept lines go through calc.save by section id: the section stays linked to its tender line.
 */
function BordereauReview({ draft, payload }: { draft: CalcAiDraft; payload: Extract<CalcAiDraft['payload'], { task: 'bordereau' }> }) {
  const { t } = useTranslation('calc');
  const client = useApiClient();
  const navigate = useNavigate();
  const write = useAiWrite();
  const errorText = useErrorText();
  const est = useOp(calcGet, { id: payload.estimateId });
  const { kept, toggle, count } = useAll(payload.lines.length);
  const [error, setError] = useState<unknown>(null);
  const titleOf = (id: string) => est.data?.sections.find((s) => s.id === id)?.title ?? '';

  async function apply() {
    setError(null);
    const r = await write.run(async () => {
      const e = await client.callOp(calcGet, { id: payload.estimateId });
      const base = {
        groups: e.groups,
        sections: e.sections.map((s) => ({ id: s.id, groupId: s.groupId, position: s.position, title: s.title, mode: s.mode, priceNo: s.priceNo, unit: s.unit, qty: s.qty })),
      };
      const patch = bordereauPatch(base, payload.groups, payload.lines.filter((_, i) => kept[i]), () => crypto.randomUUID());
      await client.callOp(calcSave, { id: payload.estimateId, revision: e.revision, patch });
      await client.callOp(calcAiDecide, { id: draft.id, resultId: payload.estimateId, accepted: count });
      return payload.estimateId;
    });
    if (r) void navigate(`/a/calculateur/calculs?id=${r}`);
    else setError(write.refusal ?? 'generic');
  }

  return (
    <article className="o-calc-ai__card">
      <h4>{t('ai.kinds.bordereau', { count: payload.lines.length })}</h4>
      <Flags flags={payload.flags} />
      <ul className="o-calc-ai__lines">
        {payload.lines.map((l, i) => (
          <li key={l.section}>
            <label>
              <input type="checkbox" checked={kept[i] ?? false} onChange={() => toggle(i)} />
              <span className="o-calc-ai__label">
                {l.group !== null && <em>{payload.groups[l.group]?.title}</em>}
                {l.label ?? t('ai.titleKept')}
                <em>{titleOf(l.section)}</em>
              </span>
              {l.qty !== null && (
                <bdi dir="ltr" className="o-calc-ai__qty">
                  {l.qty}
                </bdi>
              )}
              {l.qtyGuessed && <strong className="o-calc-ai__check">{t('ai.check')}</strong>}
            </label>
          </li>
        ))}
      </ul>
      {payload.lines.length >= 200 && <p className="o-calc-ai__none">{t('ai.more', { from: payload.from + 200 + 1 })}</p>}
      <p className="o-calc-ai__count">{t('ai.kept', { n: count, count: payload.lines.length })}</p>
      {error !== null && (
        <p role="alert" className="o-calc-note" data-tone="error">
          {typeof error === 'string' ? t(errorKey(error)) : errorText(error)}
        </p>
      )}
      <div className="o-calc-ai__actions">
        <button type="button" className="o-btn o-btn--primary" disabled={write.busy || count === 0} onClick={() => void apply()}>
          {t('ai.apply')}
        </button>
        <Reject id={draft.id} busy={write.busy} onRun={write.run} />
      </div>
    </article>
  );
}

// ---- a supplier price list --------------------------------------------------------------------------------------------------

/** The picture crop of a row: a window on the photo (CSS only, no library); a PDF shows its page number. */
function Crop({ fileUrlOf, mime, page, box }: { fileUrlOf: string | null; mime: string | null; page: number; box: readonly number[] | null }) {
  const { t } = useTranslation('calc');
  if (fileUrlOf && mime?.startsWith('image/') && box) {
    const [x0, y0, x1, y1] = box as [number, number, number, number];
    const w = Math.max(1, x1 - x0);
    const h = Math.max(1, y1 - y0);
    return (
      <span
        className="o-calc-ai__crop"
        role="img"
        aria-label={t('ai.crop')}
        style={{
          backgroundImage: `url(${fileUrlOf})`,
          backgroundSize: `${(1000 / w) * 100}% ${(1000 / h) * 100}%`,
          backgroundPosition: `${w >= 1000 ? 0 : (x0 / (1000 - w)) * 100}% ${h >= 1000 ? 0 : (y0 / (1000 - h)) * 100}%`,
          aspectRatio: `${w} / ${h}`,
        }}
      />
    );
  }
  return <span className="o-calc-ai__page">{t('ai.page', { n: page })}</span>;
}

function PricesReview({ draft, payload }: { draft: CalcAiDraft; payload: Extract<CalcAiDraft['payload'], { task: 'prices' }> }) {
  const { t } = useTranslation('calc');
  const client = useApiClient();
  const write = useAiWrite();
  const errorText = useErrorText();
  const { kept, toggle, count } = useAll(payload.rows.length);
  const [supplier, setSupplier] = useState(payload.supplier ?? '');
  const [listDate, setListDate] = useState(payload.listDate ?? '');
  const [basis, setBasis] = useState<'ht' | 'ttc'>('ht');
  const [prices, setPrices] = useState<string[]>(() => payload.rows.map((r) => (r.unitCostCentimes / 100).toFixed(2)));
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState<{ created: number; updated: number; same: number } | null>(null);
  const doc = useOp(driveDocumentsGet, { id: payload.documentId });
  const supplierOk = supplier.trim().length > 0;
  const old = useOp(
    calcAiOldPrices,
    { supplier: supplier.trim() || 'x', rows: payload.rows.map((r) => ({ ref: r.ref, designation: r.designation })) },
    { enabled: supplierOk },
  );
  const parsed = prices.map(dhToCentimes);
  const bad = payload.rows.some((_, i) => kept[i] && parsed[i] === null);
  const dateOk = /^\d{4}-\d{2}-\d{2}$/.test(listDate);
  // prices printed TTC are brought to HT with each row's VAT rate: a kept row without one cannot be converted
  const noVat = basis === 'ttc' && payload.rows.some((r, i) => kept[i] && r.vatRateBp === null);

  async function save() {
    setError(null);
    const r = await write.run(() =>
      client.callOp(calcAiAcceptPrices, {
        id: draft.id,
        supplier: supplier.trim(),
        listDate,
        basis,
        rows: payload.rows.flatMap((row, i) =>
          kept[i] && parsed[i] !== null ? [{ idx: i, ref: row.ref, designation: row.designation, unit: row.unit, unitCostCentimes: parsed[i]!, vatRateBp: row.vatRateBp }] : [],
        ),
      }),
    );
    if (r) setDone(r);
    else setError(write.refusal ?? 'generic');
  }

  const file = doc.data ? { url: fileUrl(apiBase(), doc.data.fileId), mime: doc.data.mime } : null;
  return (
    <article className="o-calc-ai__card">
      <h4>{t('ai.kinds.prices', { supplier: payload.supplier ?? '—' })}</h4>
      <Flags flags={payload.flags} />
      <div className="o-calc-ai__head">
        <label className="o-calc-ai__field">
          <span>{t('ai.supplier')}</span>
          <input value={supplier} maxLength={120} onChange={(e) => setSupplier(e.target.value)} />
        </label>
        <div className="o-calc-ai__field">
          <label htmlFor={`calc-list-date-${draft.id}`}>{t('ai.listDate')}</label>
          <DateInput id={`calc-list-date-${draft.id}`} value={listDate || null} onChange={(v) => setListDate(v ?? '')} formatHint stops="form" />
        </div>
      </div>
      <fieldset className="o-calc-ai__basis">
        <legend>{t('ai.basis.label')}</legend>
        {(['ht', 'ttc'] as const).map((b) => (
          <label key={b}>
            <input type="radio" name={`basis-${draft.id}`} checked={basis === b} onChange={() => setBasis(b)} />
            {t(b === 'ht' ? 'ai.basis.ht' : 'ai.basis.ttc')}
          </label>
        ))}
      </fieldset>
      {noVat && (
        <p role="alert" className="o-calc-note" data-tone="error">
          {t('ai.errors.vat_missing')}
        </p>
      )}
      <ul className="o-calc-ai__lines">
        {payload.rows.map((r, i) => {
          const o = old.data?.[i] ?? null;
          return (
            <li key={i}>
              <label>
                <input type="checkbox" checked={kept[i] ?? false} onChange={() => toggle(i)} />
                <span className="o-calc-ai__label">
                  {r.ref && <bdi dir="ltr">{r.ref} </bdi>}
                  {rowLabel(r)}
                </span>
              </label>
              <Crop fileUrlOf={file?.url ?? null} mime={file?.mime ?? null} page={r.page} box={r.box} />
              <span className="o-calc-ai__old">{o ? t('ai.old', { price: money(o.costCentimes), date: o.listDate }) : old.isPending && supplierOk ? '…' : t('ai.noOld')}</span>
              <input
                className="o-calc-ai__price"
                aria-label={t(basis === 'ht' ? 'ai.printed' : 'ai.printedTtc')}
                inputMode="decimal"
                dir="ltr"
                value={prices[i]}
                aria-invalid={parsed[i] === null}
                onChange={(e) => setPrices((p) => p.map((v, j) => (j === i ? e.target.value : v)))}
              />
              <span className="o-calc-ai__vat">{r.vatRateBp === null ? t('ai.vatNone') : t('ai.vat', { rate: String(r.vatRateBp / 100) })}</span>
            </li>
          );
        })}
      </ul>
      <p className="o-calc-ai__count">{t('ai.kept', { n: count, count: payload.rows.length })}</p>
      {done && (
        <p role="status" className="o-calc-note" data-tone="info">
          {t('ai.priceSaved', { created: t('ai.saved.created', { count: done.created }), updated: t('ai.saved.updated', { count: done.updated }), same: t('ai.saved.same', { count: done.same }) })}
        </p>
      )}
      {error !== null && (
        <p role="alert" className="o-calc-note" data-tone="error">
          {typeof error === 'string' ? t(errorKey(error)) : errorText(error)}
        </p>
      )}
      <div className="o-calc-ai__actions">
        <button type="button" className="o-btn o-btn--primary" disabled={write.busy || count === 0 || bad || noVat || !supplierOk || !dateOk || done !== null} onClick={(e) => { if (!badDateIn(e.currentTarget.closest('article'))) void save(); }}>
          {t('ai.save')}
        </button>
        <Reject id={draft.id} busy={write.busy} onRun={write.run} />
      </div>
    </article>
  );
}
