// Poste de travail (plan 4 Block B; Mosaid only, no Odoo reference): the worker's screen on the shared shop phone,
// phone width first, in the app's look (o-btn, tokens). Ali's rule: workers may not read well, so the screen is
// simple: faces, photos, big buttons with an icon AND a short word, few choices per screen.
//   1. Qui êtes-vous ?  the faces (employees.faces); a tap = me (?w=<id>). Only on the shared shop phone: on a personal
//                       login the server says which face is mine (isSelf) and my own work opens at once. The chef
//                       (production.manage) may still change person, to record for somebody else.
//   2. Mon travail      my steps now (Pause / Terminé), the next job (Commencer), every open run (?run=<id>).
//   3. A run            its steps in order: À faire / En cours (+ who) / Terminée; Commencer, Reprendre, Pause,
//                       Terminé for me; Matière utilisée (?m=1).
//   4. Matière          item photos (search), the quantity on a number pad, Utilisé / Retourné au stock, Envoyer:
//                       a PROPOSED line (usages.propose) the office confirms; stock does not move.
//   5. 60 s untouched   back to "Qui êtes-vous ?" (shared phone).
// Only shop-safe ops (shopfloor.board, employees.faces, steps.record, steps.done, items.list, units.list,
// usages.propose): a shop phone holds production.draft alone. Before a tap is written the board is read again,
// so a tap already done (here or on another phone) says so instead of writing; after each write the board is read
// again. No stock quantity, no price, no cost on this screen.
import { employeesFaces, itemsList, shopfloorBoard, stepsDone, stepsRecord, unitsList, usagesPropose, type OpOutput } from '@erp/contract';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { useSession } from '../../auth/session';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { SearchIcon } from '../../views/icons';
import { ChevronIcon } from '../../views/icons-shell';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { useOpenable } from '../links';
import { photoUrl } from '../ventes/produits.values';
import { forget, forgetPrefix, withEvent } from './events';
import { BackIcon, BoxIcon, DoneIcon, EraseIcon, PauseIcon, PlayIcon, ResumeIcon, ReturnIcon, SwapPersonIcon } from './icons';
import {
  findStep,
  matchItems,
  myWork,
  nextJob,
  PAD_KEYS,
  padQty,
  pressKey,
  progress,
  qtyText,
  refusalOf,
  runRef,
  runsInOrder,
  stepLabel,
  stepsInOrder,
  stepState,
  type BoardRun,
  type BoardStep,
  type Item,
  type PadKey,
} from './logic';
import './poste.css';
import { unitLabel } from '../../i18n/seed-label';

type Face = OpOutput<typeof employeesFaces>[number];
type Tap = 'start' | 'pause' | 'done';
interface Note {
  tone: 'alert' | 'status';
  text: string;
}

/** No touch for this long on a chosen worker -> back to "Qui êtes-vous ?" (shared phone). */
export const IDLE_MS = 60_000;

/** Calls onIdle after `ms` without a touch, a key or a scroll while active. */
export function useIdle(active: boolean, onIdle: () => void, ms = IDLE_MS): void {
  const cb = useRef(onIdle);
  useEffect(() => {
    cb.current = onIdle;
  });
  useEffect(() => {
    if (!active) return;
    const fire = () => cb.current();
    let timer = setTimeout(fire, ms);
    const reset = () => {
      clearTimeout(timer);
      timer = setTimeout(fire, ms);
    };
    const events = ['pointerdown', 'keydown', 'touchstart', 'wheel'] as const;
    for (const e of events) window.addEventListener(e, reset, { capture: true, passive: true });
    return () => {
      clearTimeout(timer);
      for (const e of events) window.removeEventListener(e, reset, { capture: true });
    };
  }, [active, ms]);
}

// ---- small pieces ----

/** A worker's face from /v1/files; the initial when there is none or it does not load. */
function FaceImg({ face, size = 'md' }: { face: Pick<Face, 'displayName' | 'facePhotoPath'>; size?: 'sm' | 'md' | 'lg' }) {
  const [broken, setBroken] = useState(false);
  const src = photoUrl(face.facePhotoPath);
  return (
    <span className="o-ps-face" data-size={size} aria-hidden="true">
      {src && !broken ? <img src={src} alt={''} loading="lazy" onError={() => setBroken(true)} /> : <span className="o-ps-face__initial">{face.displayName.trim().charAt(0).toUpperCase()}</span>}
    </span>
  );
}

/** A product / step / item photo; a drawn box when there is none. */
function Photo({ path, size = 'md' }: { path: string; size?: 'sm' | 'md' | 'lg' }) {
  const [broken, setBroken] = useState(false);
  const src = photoUrl(path);
  return (
    <span className="o-ps-photo" data-size={size} aria-hidden="true">
      {src && !broken ? <img src={src} alt={''} loading="lazy" onError={() => setBroken(true)} /> : <BoxIcon className="o-ps-photo__none" />}
    </span>
  );
}

function Big({ icon, children, tone = 'primary', onClick, disabled, pressed, wide }: { icon: ReactNode; children: ReactNode; tone?: 'primary' | 'secondary' | 'done'; onClick: () => void; disabled?: boolean; pressed?: boolean; wide?: boolean }) {
  return (
    <button
      type="button"
      className={`o-btn ${tone === 'secondary' ? 'o-btn--secondary' : 'o-btn--primary'} o-ps-big`}
      data-tone={tone}
      data-wide={wide || undefined}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
    >
      <span className="o-ps-big__icon">{pressed ? <DoneIcon /> : icon}</span>
      <span>{children}</span>
    </button>
  );
}

function NoteLine({ note }: { note: Note | null }) {
  if (!note) return null;
  return (
    <p className="o-ps-note" data-tone={note.tone} role={note.tone}>
      {note.text}
    </p>
  );
}

function RunLine({ run }: { run: BoardRun }) {
  const { t } = useTranslation('poste');
  return (
    <span className="o-ps-sub">
      {[t('run.ref', { ref: runRef(run) }), t('run.qty', { qty: qtyText(run.quantity) })].join(' · ')}
    </span>
  );
}

/** Who is on a step now: small faces with their first name. */
function OnStep({ ids, faces }: { ids: string[]; faces: ReadonlyMap<string, Face> }) {
  const people = ids.map((id) => faces.get(id)).filter((f): f is Face => !!f);
  if (people.length === 0) return null;
  return (
    <span className="o-ps-on">
      {people.map((f) => (
        <span key={f.id} className="o-ps-on__who">
          <FaceImg face={f} size="sm" />
          {f.displayName.split(' ')[0]}
        </span>
      ))}
    </span>
  );
}

// ---- 1. Qui êtes-vous ? ----

function WhoPicker({ faces, onPick }: { faces: Face[]; onPick: (id: string) => void }) {
  const { t } = useTranslation('poste');
  const navigate = useNavigate();
  const canAdd = useOpenable()('/a/employes/nouveau') !== null;
  const sorted = [...faces].sort((a, b) => a.displayName.localeCompare(b.displayName, 'fr'));
  return (
    <section className="o-ps-who" aria-labelledby="o-ps-who-title">
      <h2 id="o-ps-who-title" className="o-ps-h1">
        {t('who.title')}
      </h2>
      <p className="o-ps-muted">{t('who.help')}</p>
      {sorted.length === 0 ? (
        canAdd ? <Empty title={t('who.empty')} help={t('who.emptyAdd')} action={{ label: t('who.add'), onClick: () => navigate('/a/employes/nouveau') }} /> : <Empty title={t('who.empty')} help={t('who.emptyHelp')} />
      ) : (
        <ul className="o-ps-faces" aria-label={t('who.grid')}>
          {sorted.map((f) => (
            <li key={f.id}>
              <button type="button" className="o-ps-facecard" onClick={() => onPick(f.id)}>
                <FaceImg face={f} size="lg" />
                <span className="o-ps-facecard__name">{f.displayName}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ---- the step buttons for me ----

interface Actions {
  busy: string | null;
  tap: (what: Tap, run: BoardRun, step: BoardStep) => void;
}

function StepButtons({ run, step, me, actions }: { run: BoardRun; step: BoardStep; me: string; actions: Actions }) {
  const { t } = useTranslation('poste');
  const off = actions.busy !== null;
  if (step.running.includes(me))
    return (
      <div className="o-ps-buttons">
        <Big tone="secondary" icon={<PauseIcon />} disabled={off} onClick={() => actions.tap('pause', run, step)}>
          {t('btn.pause')}
        </Big>
        <Big tone="done" icon={<DoneIcon />} disabled={off} onClick={() => actions.tap('done', run, step)}>
          {t('btn.done')}
        </Big>
      </div>
    );
  return (
    <div className="o-ps-buttons">
      <Big icon={step.done ? <ResumeIcon /> : <PlayIcon />} tone={step.done ? 'secondary' : 'primary'} disabled={off} onClick={() => actions.tap('start', run, step)}>
        {t(step.done ? 'btn.resume' : 'btn.start')}
      </Big>
    </div>
  );
}

/** A step of a run as a big card: product photo, step photo + name, OF, quantity, the buttons. */
function JobCard({ run, step, me, actions, onOpen }: { run: BoardRun; step: BoardStep; me: string; actions: Actions; onOpen: () => void }) {
  const id = useId();
  return (
    <article className="o-ps-job" aria-labelledby={id} data-step={step.stepId}>
      <button type="button" className="o-ps-job__what" onClick={onOpen}>
        <span className="o-ps-job__photos">
          <Photo path={run.productPhotoPath} size="lg" />
          <Photo path={step.photoPath} size="md" />
        </span>
        <span className="o-ps-job__text">
          <span id={id} className="o-ps-job__step">
            {stepLabel(step)}
          </span>
          <span className="o-ps-job__product">{run.productName}</span>
          <RunLine run={run} />
        </span>
        <ChevronIcon className="o-ps-open" />
      </button>
      <StepButtons run={run} step={step} me={me} actions={actions} />
    </article>
  );
}

// ---- 2. Mon travail ----

function MyWork({ board, me, actions, onRun }: { board: BoardRun[]; me: string; actions: Actions; onRun: (runId: string) => void }) {
  const { t } = useTranslation('poste');
  if (board.length === 0) return <Empty title={t('work.empty')} help={t('work.emptyHelp')} />;
  const mine = myWork(board, me);
  const next = nextJob(board);
  return (
    <div className="o-ps-work">
      <section className="o-ps-block" aria-labelledby="o-ps-now">
        <h2 id="o-ps-now" className="o-ps-h2">
          {t('work.now')}
        </h2>
        {mine.length === 0 ? (
          <p className="o-ps-muted">{t('work.nowEmpty')}</p>
        ) : (
          mine.map((j) => <JobCard key={`${j.run.runId}|${j.step.stepId}`} run={j.run} step={j.step} me={me} actions={actions} onOpen={() => onRun(j.run.runId)} />)
        )}
      </section>
      <section className="o-ps-block" aria-labelledby="o-ps-next">
        <h2 id="o-ps-next" className="o-ps-h2">
          {t('work.next')}
        </h2>
        {next ? <JobCard run={next.run} step={next.step} me={me} actions={actions} onOpen={() => onRun(next.run.runId)} /> : <p className="o-ps-muted">{t('work.nextEmpty')}</p>}
      </section>
      <section className="o-ps-block" aria-labelledby="o-ps-all">
        <h2 id="o-ps-all" className="o-ps-h2">
          {t('work.all')}
        </h2>
        <ul className="o-ps-runs">
          {runsInOrder(board).map((r) => {
            const p = progress(r);
            return (
              <li key={r.runId}>
                <button type="button" className="o-ps-runcard" onClick={() => onRun(r.runId)}>
                  <Photo path={r.productPhotoPath} size="lg" />
                  <span className="o-ps-runcard__text">
                    <span className="o-ps-runcard__name">{r.productName}</span>
                    <RunLine run={r} />
                    <span className="o-ps-progress">
                      <span className="o-ps-progress__bar" aria-hidden="true">
                        <span style={{ inlineSize: `${p.total ? Math.round((100 * p.done) / p.total) : 0}%` }} />
                      </span>
                      {t('run.progress', { done: p.done, total: p.total })}
                    </span>
                  </span>
                  <ChevronIcon className="o-ps-open" />
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

// ---- 3. A run ----

function RunHead({ run }: { run: BoardRun }) {
  return (
    <header className="o-ps-runhead">
      <Photo path={run.productPhotoPath} size="lg" />
      <div className="o-ps-runhead__text">
        <h2 className="o-ps-h1">{run.productName}</h2>
        <RunLine run={run} />
      </div>
    </header>
  );
}

function RunScreen({ run, me, faces, actions, onBack, onMaterial }: { run: BoardRun; me: string; faces: ReadonlyMap<string, Face>; actions: Actions; onBack: () => void; onMaterial: () => void }) {
  const { t } = useTranslation('poste');
  const steps = stepsInOrder(run);
  return (
    <div className="o-ps-run">
      <div className="o-ps-topbar">
        <Big tone="secondary" icon={<BackIcon />} onClick={onBack}>
          {t('run.back')}
        </Big>
      </div>
      <RunHead run={run} />
      <h3 className="o-ps-h2">{t('run.steps')}</h3>
      {steps.length === 0 ? (
        <p className="o-ps-muted">{t('run.noSteps')}</p>
      ) : (
        <ol className="o-ps-steps">
          {steps.map((s) => {
            const state = stepState(s, me);
            return (
              <li key={s.stepId} className="o-ps-step" data-state={state} aria-label={s.name}>
                <div className="o-ps-step__what">
                  <Photo path={s.photoPath} size="md" />
                  <div className="o-ps-step__text">
                    <span className="o-ps-step__name">
                      {stepLabel(s)}
                    </span>
                    <span className="o-ps-state" data-state={state}>
                      {state === 'done' && <DoneIcon className="o-ps-state__icon" />}
                      {t(`state.${state}`)}
                    </span>
                    <OnStep ids={s.running} faces={faces} />
                  </div>
                </div>
                <StepButtons run={run} step={s} me={me} actions={actions} />
              </li>
            );
          })}
        </ol>
      )}
      <Big tone="secondary" icon={<BoxIcon />} wide onClick={onMaterial}>
        {t('btn.material')}
      </Big>
    </div>
  );
}

// ---- 4. Matière utilisée ----

function NumberPad({ value, unit, onKey }: { value: string; unit: string; onKey: (k: PadKey) => void }) {
  const { t } = useTranslation('poste');
  return (
    <div className="o-ps-pad">
      <output className="o-ps-pad__value" aria-label={t('mat.qty')} aria-live="polite">
        <span>{value || '0'}</span>
        {unit && <span className="o-ps-pad__unit">{unit}</span>}
      </output>
      <div className="o-ps-pad__keys">
        {PAD_KEYS.map((k) => (
          <button key={k} type="button" className="o-btn o-btn--secondary o-ps-pad__key" aria-label={k === 'back' ? t('btn.erase') : k === ',' ? t('btn.comma') : k} onClick={() => onKey(k)}>
            {k === 'back' ? <EraseIcon className="o-ps-pad__icon" /> : k}
          </button>
        ))}
      </div>
    </div>
  );
}

function Material({ run, me, onBack, onSent }: { run: BoardRun; me: string; onBack: () => void; onSent: () => void }) {
  const { t } = useTranslation('poste');
  const client = useApiClient();
  const items = useOp(itemsList, {});
  const units = useOp(unitsList, {});
  const [query, setQuery] = useState('');
  const [item, setItem] = useState<Item | null>(null);
  const [text, setText] = useState('');
  const [direction, setDirection] = useState<'used' | 'returned'>('used');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const sending = useRef(false);
  // a material line kept after a lost answer is not retried once the worker leaves the item: forget it, so the
  // same item and quantity sent later on purpose is a new line (not merged into the first one by its id)
  const usePrefix = `use|${JSON.stringify({ runId: run.runId })}`.slice(0, -1);
  useEffect(() => () => forgetPrefix(usePrefix), [usePrefix]);

  const top = (
    <div className="o-ps-topbar">
      <Big
        tone="secondary"
        icon={<BackIcon />}
        onClick={
          item
            ? () => {
                forgetPrefix(usePrefix);
                setItem(null);
              }
            : onBack
        }
      >
        {t('run.back')}
      </Big>
    </div>
  );

  if (items.isPending || units.isPending) return <Loading rows={4} />;
  const failed = items.error ?? units.error;
  if (failed)
    return (
      <div className="o-ps-mat">
        {top}
        <ErrorState
          error={failed}
          onRetry={() => {
            void items.refetch();
            void units.refetch();
          }}
        />
      </div>
    );

  if (!item) {
    const shown = matchItems(items.data ?? [], query);
    return (
      <div className="o-ps-mat">
        {top}
        <h2 className="o-ps-h1">{t('mat.title')}</h2>
        <RunLine run={run} />
        <label className="o-ps-search">
          <SearchIcon className="o-ps-search__icon" />
          <input className="o-field__input" type="search" aria-label={t('mat.search')} placeholder={t('mat.search')} value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <p className="o-ps-muted">{t('mat.pick')}</p>
        {shown.length === 0 ? (
          <Empty title={t('mat.empty')} />
        ) : (
          <ul className="o-ps-items" aria-label={t('mat.grid')}>
            {shown.map((i) => (
              <li key={i.id}>
                <button
                  type="button"
                  className="o-ps-itemcard"
                  onClick={() => {
                    setItem(i);
                    setText('');
                    setDirection('used');
                    setNote(null);
                  }}
                >
                  <Photo path={i.photoPath} size="lg" />
                  <span className="o-ps-itemcard__name">{i.name}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  const unit = unitLabel(units.data?.find((u) => u.id === item.baseUnitId)?.code ?? '');
  const qty = padQty(text);
  const send = async () => {
    if (sending.current || qty === null) return;
    sending.current = true;
    setBusy(true);
    setNote(null);
    try {
      // W2-E (FAB-07.1): the line comes out of / goes back into the run's store (none = the default warehouse)
      const input = { runId: run.runId, itemId: item.id, unitId: item.baseUnitId, qty, direction, employeeId: me, ...(run.locationId ? { locationId: run.locationId } : {}) };
      await withEvent(`use|${JSON.stringify(input)}`, (clientEventId) => client.callOp(usagesPropose, { clientEventId, ...input }));
      onSent();
    } catch (e) {
      setNote({ tone: 'alert', text: t(`refusal.${refusalOf(e)}`) });
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="o-ps-mat">
      {top}
      <div className="o-ps-chosen">
        <Photo path={item.photoPath} size="lg" />
        <div className="o-ps-chosen__text">
          <h2 className="o-ps-h1">{item.name}</h2>
          <RunLine run={run} />
        </div>
      </div>
      <NumberPad value={text} unit={unit} onKey={(k) => setText((v) => pressKey(v, k))} />
      <div className="o-ps-buttons" role="group" aria-label={t('mat.direction')}>
        <Big tone="secondary" icon={<BoxIcon />} pressed={direction === 'used'} onClick={() => setDirection('used')}>
          {t('btn.used')}
        </Big>
        <Big tone="secondary" icon={<ReturnIcon />} pressed={direction === 'returned'} onClick={() => setDirection('returned')}>
          {t('btn.returned')}
        </Big>
      </div>
      <NoteLine note={note} />
      <div className="o-ps-confirm">
        <Big icon={<DoneIcon />} wide disabled={busy || qty === null} onClick={() => void send()}>
          {busy ? t('btn.sending') : t('btn.send')}
        </Big>
      </div>
    </div>
  );
}

// ---- the page ----

export function PostePage() {
  const { t } = useTranslation('poste');
  const a = useAction();
  const label = useLabel();
  const client = useApiClient();
  const [params, setParams] = useSearchParams();
  const [note, setNote] = useState<Note | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const sending = useRef(false);
  const facesQ = useOp(employeesFaces, {});
  const wanted = params.get('w');
  const { shared } = useSession();
  const chef = usePermissions().has('production.manage');
  const faceList = facesQ.data ?? [];
  // my own face, on my own login (never on the shared phone, where anybody may stand)
  const self = shared ? null : (faceList.find((f) => f.isSelf) ?? null);
  const asked = faceList.find((f) => f.id === wanted) ?? null;
  const picking = chef && params.get('who') === '1';
  const me = self === null ? asked : picking ? null : chef && asked ? asked : self;
  const board = useOp(shopfloorBoard, {}, { enabled: me !== null });
  const runId = params.get('run');
  const material = params.get('m') === '1';

  const go = (next: { w?: string | null; run?: string | null; m?: boolean }, opts: { replace?: boolean; note?: Note | null } = {}) => {
    const p = new URLSearchParams();
    if (next.w) p.set('w', next.w);
    if (next.run) p.set('run', next.run);
    if (next.m) p.set('m', '1');
    setParams(p, { replace: opts.replace ?? false });
    setNote(opts.note ?? null);
  };

  useIdle(me !== null && me !== self, () => go({}, { replace: true }));

  const tap = async (what: Tap, run: BoardRun, step: BoardStep) => {
    if (sending.current || !me) return;
    sending.current = true;
    setBusy(`${what}|${run.runId}|${step.stepId}`);
    setNote(null);
    try {
      // read the board again first: a tap already made (here or on another phone) is said, not written
      const fresh = await board.refetch();
      const now = fresh.isError ? step : findStep(fresh.data, run.runId, step.stepId);
      if (!now) {
        setNote({ tone: 'status', text: t('note.gone') });
        return;
      }
      const on = now.running.includes(me.id);
      const key = (kind: 'start' | 'finish' | 'done') => `${kind}|${run.runId}|${step.stepId}|${me.id}`;
      // A fresh board says what landed: "on" -> any kept start landed and any kept finish / Terminé is stale;
      // "off" -> any kept finish / Terminé landed or is moot. A kept start while "off" stays (its retry keeps its id).
      if (!fresh.isError) {
        if (on) forget(key('start'), key('finish'), key('done'));
        else forget(key('finish'), key('done'));
      }
      if (what === 'start' && on) {
        setNote({ tone: 'status', text: t('note.alreadyOn') });
        return;
      }
      if (what !== 'start' && !on) {
        setNote({ tone: 'status', text: t('note.alreadyOff') });
        return;
      }
      const base = { runId: run.runId, stepId: step.stepId, employeeId: me.id };
      if (what === 'done') {
        await withEvent(key('done'), (clientEventId, deviceAt) => client.callOp(stepsDone, { clientEventId, ...base, deviceAt }));
        forget(key('start'), key('finish'));
      } else {
        const kind = what === 'start' ? 'start' : 'finish';
        await withEvent(key(kind), (clientEventId, deviceAt) => client.callOp(stepsRecord, { clientEventId, ...base, kind, deviceAt }));
        if (kind === 'start') forget(key('finish'), key('done'));
        else forget(key('start'), key('done'));
      }
      await board.refetch();
    } catch (e) {
      const r = refusalOf(e);
      setNote({ tone: 'alert', text: t(`refusal.${r}`) });
      if (r !== 'network') void board.refetch();
    } finally {
      sending.current = false;
      setBusy(null);
    }
  };
  const actions: Actions = { busy, tap: (w, r, s) => void tap(w, r, s) };

  let body: ReactNode;
  if (facesQ.isPending) body = <Loading rows={6} />;
  else if (facesQ.isError) body = <ErrorState error={facesQ.error} onRetry={() => void facesQ.refetch()} />;
  else if (!me) body = <WhoPicker faces={facesQ.data} onPick={(id) => go({ w: id })} />;
  else {
    const faces = new Map(facesQ.data.map((f) => [f.id, f]));
    let inner: ReactNode;
    if (board.isPending) inner = <Loading rows={4} />;
    else if (board.isError) inner = <ErrorState error={board.error} onRetry={() => void board.refetch()} />;
    else if (runId) {
      const run = board.data.find((r) => r.runId === runId);
      if (!run)
        inner = (
          <div className="o-ps-run">
            <div className="o-ps-topbar">
              <Big tone="secondary" icon={<BackIcon />} onClick={() => go({ w: me.id })}>
                {t('run.back')}
              </Big>
            </div>
            <Empty title={t('run.gone')} />
          </div>
        );
      else if (material) inner = <Material run={run} me={me.id} onBack={() => go({ w: me.id, run: run.runId })} onSent={() => go({ w: me.id, run: run.runId }, { replace: true, note: { tone: 'status', text: t('mat.sent') } })} />;
      else inner = <RunScreen run={run} me={me.id} faces={faces} actions={actions} onBack={() => go({ w: me.id })} onMaterial={() => go({ w: me.id, run: run.runId, m: true })} />;
    } else inner = <MyWork board={board.data} me={me.id} actions={actions} onRun={(id) => go({ w: me.id, run: id })} />;
    body = (
      <>
        <header className="o-ps-me">
          <FaceImg face={me} size="md" />
          <span className="o-ps-me__name">{me.displayName}</span>
          {(self === null || chef) && (
            <Big tone="secondary" icon={<SwapPersonIcon />} onClick={() => (self ? setParams({ who: '1' }) : go({}))}>
              {t('who.change')}
            </Big>
          )}
        </header>
        <NoteLine note={note} />
        {inner}
      </>
    );
  }

  return (
    <div className="o-list-view o-ps">
      <ControlPanel start={<Breadcrumbs crumbs={[{ label: label(a.action.titleKey) }]} />} />
      <div className="o-content">
        <div className="o-ps-page">{body}</div>
      </div>
    </div>
  );
}
