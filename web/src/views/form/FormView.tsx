// A record screen from its FormDef (plan W11; catalogue V-03 / V-04 / G-21): control panel with the
// two-line breadcrumb and the save / discard indicator, statusbar, sheet with title, two field groups,
// notebook with the editable lines and the server's totals. Leaving with unsaved changes asks first.
// The views catalogue first (i18n/index.ts): this engine's chunk loads it.
import '../../i18n/ns/views';
import { useQueryClient } from '@tanstack/react-query';
import { meCompany } from '@erp/contract';
import { lazy, Suspense, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useBlocker, useLocation, useNavigate } from 'react-router';
import { draftChanged, expectedOf, forgetSave, saveUnanswered } from '../../api/draft-revision';
import { ApiFailure } from '../../api/errors';
import { refreshAfterWrite, useApiClient, useOp } from '../../api/query';
import { leaveTo } from '../../shell/trail-steps';
import { Shape } from '../../mosaid/Shape';
import { useSession } from '../../auth/session';
import { Money } from '../../i18n/Money';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { grants, linkAllowed } from '../../apps/permissions';
import { i18n, withArabic } from '../../i18n';
import { badDateIn } from '../../lib/bad-date';
import { isKept, keptText, refreshKept } from '../../offline/kept';
import { useLabel, usePermissions } from '../../shell/context';
import MissingRecord from '../../shell/MissingRecord';
import { bureauView, DocumentFrame, RecordTotals } from '../bureau/Bureau';
import { ControlPanel } from '../ControlPanel';
import { ReadOnlyNote, useReadOnly, writes } from '../read-only';
import { Dropdown } from '../Dropdown';
import { Dialog } from '../dialog/Dialog';
import { BuildingIcon, CameraPlusIcon, CaretDownIcon, ChevronIcon, FlaskIcon, GearIcon, MoreIcon, InOutIcon, InvoiceIcon, LockIcon, PersonIcon, RefreshIcon, SalesIcon, SaveIcon, StarIcon, SwapIcon, TruckIcon } from '../icons';
import { showStubs } from '../replica';
import { Empty, ErrorState, Loading, useToast } from '../states/states';
import { Chatter } from '../chatter/Chatter';
import { EmailPreview } from '../preview/EmailPreview';
import { documentPdfUrl, openBlankTab } from '../preview/pdf';
import './sticky-action.css';
import { DraftChanged } from './DraftChanged';
import { LinesEditor } from './LinesEditor';
import { Statusbar } from './Statusbar';
import { useMediaQuery } from '../../styles/useMediaQuery';
import type { ErrorDialog, FieldDef, FormAction, FormContext, FormDef, SmartButton } from './types';
import { FieldRow } from './widgets';

const RecordDesk = lazy(() => withArabic(import('../bureau/RecordDesk')));

// oxlint-disable-next-line typescript/no-explicit-any -- each form has its own record / draft types (checked in its definition)
type AnyForm = FormDef<any, any, any>;

export function FormView({ def, recordId }: { def: AnyForm; recordId: string }) {
  const isNew = recordId === 'new';
  const location = useLocation();
  const copy = location.state?.duplicate;
  // Only pass the ID between screens. Read the source again under the current company and permissions.
  const navigate = useNavigate();
  const sourceId = isNew && (def.duplicate || def.duplicateDialog) && copy?.form === def.key && typeof copy.id === 'string' ? copy.id : null;
  const readId = isNew ? sourceId : recordId;
  const q = def.useRecord(readId);
  const company = useOp(meCompany, {}, { enabled: def.usesCompany === true });
  const ctx: FormContext = { company: def.usesCompany && company.data ? company.data : null };
  const granted = usePermissions();
  const a = useAction();
  const { t } = useTranslation('views');
  // something is typed or a window is open: a re-read that failed must not take it away
  const [held, setHeld] = useState(false);
  if (isNew && !grants(granted, a.action.list?.createNeeds ?? [])) {
    return <div className="o-content"><Empty title={t('creation.restricted')} help={t('creation.ask')} /><Link to={`/a/${a.app.id}/${a.actionId}`}>{t('creation.back')}</Link></div>;
  }
  if (readId && q.isPending) return <Loading rows={6} />;
  if (readId && q.error && !(held && q.data)) return isMissing(q.error, readId) ? <NotFound /> : <ErrorState error={q.error} onRetry={q.refetch} />;
  if (readId && !q.data) return <NotFound />;
  if (sourceId && def.duplicateDialog) return <def.duplicateDialog rec={q.data} onClose={() => void navigate(-1)} />;
  if (isNew && def.createStub) return <NotFound />;
  if (sourceId && def.usesCompany && company.isPending) return <Loading rows={3} />;
  if (sourceId && def.usesCompany && !ctx.company) return <ErrorState error={company.error} onRetry={company.refetch} />;
  return <FormScreen key={sourceId ? `copy-${sourceId}` : recordId} def={def} rec={isNew ? null : q.data} isNew={isNew} source={sourceId ? q.data : null} ctx={ctx} onHold={setHeld} />;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The server has no such record, or the address holds no record's id (the read is then refused before it is sent): trying again cannot help. */
const isMissing = (e: unknown, id: string) => e instanceof ApiFailure && (e.status === 404 || (e.code === 'invalid_input' && !UUID.test(id)));

/** The record does not exist (or is another company's): said in words, with the one way back to the list. */
function NotFound() {
  const a = useAction();
  const location = useLocation();
  // the replica keeps the reference's empty page
  if (showStubs()) return <div className="o-form-view"><ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} /><div className="o-content"><Empty /></div></div>;
  return (
    <div className="o-form-view">
      <MissingRecord to={(location.state as { from?: string } | null)?.from ?? `/a/${a.app.id}/${a.actionId}`} />
    </div>
  );
}

function FormScreen({ def, rec, isNew, source, ctx, onHold }: { def: AnyForm; rec: unknown; isNew: boolean; source: unknown; ctx: FormContext; onHold: (held: boolean) => void }) {
  const cleanFirstId = useId();
  const { t } = useTranslation('views');
  const label = useLabel();
  const granted = usePermissions();
  const readOnly = useReadOnly();
  const a = useAction();
  const client = useApiClient();
  const session = useSession();
  const toast = useToast();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const base = useMemo(() => def.toDraft(rec), [def, rec]);
  const defaults = def.useDefaults?.(rec) ?? null;
  const resolvedBase = useMemo(() => (defaults ? { ...(base as Record<string, unknown>), ...(defaults as Record<string, unknown>) } : base), [base, defaults]);
  // null = untouched; a new record may start from what the screen before handed over (def.prefill): then it is a draft not yet saved
  const [draft, setDraft] = useState<unknown>(() => {
    if (source && def.duplicate) return def.duplicate(source, def.toDraft(null), ctx);
    return isNew && def.prefill ? def.prefill(location.state, def.toDraft(null)) : null;
  });
  const current = draft ?? resolvedBase;
  const dirty = draft !== null;
  // the leave guard reads this at navigation time (state updates land a render later)
  const dirtyRef = useRef(draft !== null);
  // 1608: the record as it was when the typing began. A refetch may bring someone else's version under the draft: the save
  // still says which one the person had read. Only for a record that carries a revision; the others save as they did.
  const openedRef = useRef<unknown>(null);
  const opened = () => (dirtyRef.current ? openedRef.current ?? rec : rec);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // FW4 (MOS-UI-003): a refused save puts the cursor on the first invalid field (counts the refusals; the effect runs
  // after the fields have drawn aria-invalid)
  const [refused, setRefused] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const titleErrorId = useId();
  useEffect(() => {
    if (refused > 0) root.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [refused]);
  // counts the discards: the fields start afresh, so a mistyped date goes too (its text is the box's own, not the draft's)
  const [discards, setDiscards] = useState(0);
  const [busy, setBusy] = useState(false);
  // Synchronous re-entry lock so rapid double-clicks / Enter presses cannot start a second mutation before React commits `busy`.
  const actionBusyRef = useRef(false);
  const [failure, setFailure] = useState<unknown>(null);
  // a known refusal said in a plain sentence (FormAction.errorKeys) instead of the generic error
  const [failureText, setFailureText] = useState<string | null>(null);
  const [asking, setAsking] = useState<FormAction<unknown> | null>(null);
  // an action's own dialog (FormAction.dialog, e.g. "Créer une facture") and a refusal's dialog (errorDialogs)
  const [dialogFor, setDialogFor] = useState<FormAction<unknown> | null>(null);
  const [refusal, setRefusal] = useState<ErrorDialog<unknown> | null>(null);
  // the refusal itself, for a dialog whose detail names what the refusal carries (e.g. 0732 over-receipt lines)
  const [refusalError, setRefusalError] = useState<unknown>(null);
  // the action the refusal answered, for the detail's onRetry (run it again once the detail fixed the cause)
  const [refusedAction, setRefusedAction] = useState<FormAction<unknown> | null>(null);
  // a window that saved first waits for the record read again: never this one, from before the save
  const [opensAfter, setOpensAfter] = useState<unknown>(null);
  const openDialog = rec !== null && rec !== opensAfter ? dialogFor : null;
  const held = dirty || busy || openDialog !== null || asking !== null || refusal !== null;
  useEffect(() => {
    onHold(held);
    return () => onHold(false);
  }, [held, onHold]);
  const closeRefusal = () => {
    setRefusal(null);
    setRefusalError(null);
    setRefusedAction(null);
  };
  // V9: the "Envoyer par email" composer, as a preview (nothing is ever sent)
  const [emailing, setEmailing] = useState(false);
  const [tab, setTab] = useState(def.tabs[0]?.id ?? '');
  const phone = useMediaQuery('(width < 48em)');
  const [docsOpen, setDocsOpen] = useState(false);
  const editNeeds = typeof def.editNeeds === 'function' ? def.editNeeds(rec) : (def.editNeeds ?? []);
  const editable = def.canEdit(rec) && grants(granted, editNeeds) && !busy;
  const listPath = `/a/${a.app.id}/${a.actionId}`;

  // Leaving with unsaved changes: ask (in-app links) or let the browser ask (reload, close).
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirtyRef.current && currentLocation.pathname !== nextLocation.pathname);
  // One answer per question: the dialog stays drawn for a moment after a click, and a save takes time. A second answer,
  // or one to a move that has ended meanwhile, is an error in the router.
  const liveBlocker = useRef(blocker);
  const answered = useRef<unknown>(null);
  useEffect(() => {
    liveBlocker.current = blocker;
  }, [blocker]);
  const answerLeave = (go: 'proceed' | 'reset') => {
    const b = liveBlocker.current;
    if (b.state !== 'blocked' || answered.current === b) return;
    answered.current = b;
    b[go]();
  };
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const change = (d: unknown) => {
    if (!dirtyRef.current) openedRef.current = rec && typeof rec === 'object' && 'revision' in rec ? rec : null;
    dirtyRef.current = true;
    setDialogFor(null);
    setDraft(d);
    setErrors({});
  };

  function validateDraft(): boolean {
    const errs = def.validate(current, rec);
    if (!Object.keys(errs).length) return true;
    setErrors(errs);
    setRefused((n) => n + 1);
    return false;
  }

  // `leaving`: the user is on the way to another page, so a new record does not open on its own page first
  // (that move would end the one that is waiting).
  async function saveCore(leaving = false): Promise<boolean> {
    setFailure(null);
    setFailureText(null);
    try {
      const id = await def.save(client, current, opened(), session.transport);
      dirtyRef.current = false;
      setDraft(null);
      if (isKept(id)) {
        await refreshKept(queryClient);
        toast.success(keptText());
        if (!leaving) navigate('/hors-ligne', { replace: true });
        return true;
      }
      await refreshAfterWrite(queryClient, def.refresh);
      const note = def.savedKey?.(current, rec) ?? null;
      toast.success(note ? label(note) : t('form.saved'));
      if (isNew && !leaving) navigate(`${listPath}/${id}`, { replace: true, state: source ? null : location.state });
      return true;
    } catch (e) {
      const known = e instanceof ApiFailure ? def.saveErrorKeys?.[e.code] : undefined;
      setFailureText(def.saveErrorText?.(e) ?? (known ? label(known) : null));
      setFailure(e);
      return false;
    }
  }

  async function save(leaving = false): Promise<boolean> {
    if (actionBusyRef.current) return false;
    // before `busy`: the fields are then drawn read-only and the mistyped text would be lost
    if (badDateIn(root.current)) return false;
    if (!validateDraft()) return false;
    actionBusyRef.current = true;
    setBusy(true);
    try {
      return await saveCore(leaving);
    } finally {
      actionBusyRef.current = false;
      setBusy(false);
    }
  }

  function discard() {
    // pressed with a save on its way, before the buttons are drawn off: the save may fail, and what was typed is needed then
    if (actionBusyRef.current) return;
    // the save given up got no answer: it may be written, so the record is read again
    if (dirtyRef.current && openedRef.current && saveUnanswered(openedRef.current)) void refreshAfterWrite(queryClient, 'document');
    dirtyRef.current = false;
    setDraft(null);
    setErrors({});
    setFailure(null);
    setDiscards((n) => n + 1);
    // a discarded new record must not stay behind in the history
    if (isNew) leaveTo(navigate, listPath);
  }

  async function run(action: FormAction<unknown>) {
    if (actionBusyRef.current) return;
    if (dirty && !validateDraft()) return;
    actionBusyRef.current = true;
    // PDF: the tab is opened now, inside the click, before any await; popup blockers let a tab opened by a
    // click through but eat one opened after a network wait (W10c-7). It gets its address when the server
    // answers, and is closed again if the request fails.
    const tab = action.pdf && rec ? openBlankTab() : null;
    setBusy(true);
    setFailure(null);
    setFailureText(null);
    // what is confirmed is what was read, or what this very click saves (1608)
    const read = opened();
    forgetSave(read);
    try {
      if (dirty && !(await saveCore())) {
        tab?.close();
        return;
      }
      if (action.opens === 'duplicate' && rec && (def.duplicate || def.duplicateDialog)) {
        navigate(`${listPath}/new`, { state: { duplicate: { form: def.key, id: def.recordId(rec) } } });
      } else if (action.opens === 'preview' && rec) {
        navigate(`${listPath}/${encodeURIComponent(def.recordId(rec))}/apercu`, { state: location.state });
      } else if (action.opens === 'email' && rec) {
        setEmailing(true);
      } else if (action.pdf && rec) {
        try {
          const url = await documentPdfUrl(session.transport, action.pdf, def.recordId(rec));
          if (tab) tab.location.href = url;
          else window.open(url, '_blank', 'noopener');
        } catch (e) {
          tab?.close();
          throw e;
        }
      } else if (action.run && rec) {
        const result = await action.run(client, read, session.transport);
        await refreshAfterWrite(queryClient, def.refresh);
        const done = action.doneKeyFor?.(result);
        if (done?.warning) toast.warning(label(done.key));
        else toast.success(done ? label(done.key) : action.doneKey ? label(action.doneKey) : t('form.actionDone'));
      }
    } catch (e) {
      // someone decided the record first (409 already_decided): reload it and show it as it now is
      // (an accepted quote is shown in its "Bon de commande" state, i.e. its order), no error
      if (action.reloadOnDecided && e instanceof ApiFailure && e.code === 'already_decided') {
        await refreshAfterWrite(queryClient, def.refresh);
        const note = rec && def.onDecided ? await def.onDecided(client, rec).catch(() => null) : null;
        if (note) toast.success(note);
        return;
      }
      // the record moved meanwhile (e.g. invalid_transition: already cancelled / closed): show it as it now is
      if (e instanceof ApiFailure && action.reloadOn?.includes(e.code)) {
        await refreshAfterWrite(queryClient, def.refresh);
        return;
      }
      // a refusal with its own plain-French dialog (e.g. not_live, check_required on Confirmer)
      const dlg = e instanceof ApiFailure ? action.errorDialogs?.[e.code] : undefined;
      if (dlg) {
        setRefusalError(e);
        setRefusedAction(action);
        setRefusal(dlg);
        return;
      }
      const custom = action.errorText?.(e) ?? null;
      const known = e instanceof ApiFailure ? action.errorKeys?.[e.code] : undefined;
      if (custom) setFailureText(custom);
      else if (known) setFailureText(label(known));
      setFailure(e instanceof ApiFailure ? e : new ApiFailure(0, 'network'));
    } finally {
      actionBusyRef.current = false;
      setBusy(false);
    }
  }

  const status = def.status(rec);
  // a form with server steps (useSteps) calls its hook on every render (the def never changes for a screen)
  const serverSteps = def.useSteps?.(rec);
  const steps = [...(serverSteps ?? def.steps), ...def.extraSteps.filter((s) => s.id === status && !serverSteps?.some((x) => x.id === s.id))];
  const stepRun = rec && def.stepTo && editable && !readOnly ? def.stepTo(rec) : null;
  async function moveTo(stepId: string) {
    if (!stepRun || actionBusyRef.current) return;
    if (badDateIn(root.current)) return;
    if (dirty && !validateDraft()) return;
    actionBusyRef.current = true;
    setBusy(true);
    setFailure(null);
    setFailureText(null);
    try {
      if (dirty && !(await saveCore())) return;
      await stepRun(client, stepId);
      await refreshAfterWrite(queryClient, def.refresh);
    } catch (e) {
      setFailure(e instanceof ApiFailure ? e : new ApiFailure(0, 'network'));
      await refreshAfterWrite(queryClient, def.refresh);
    } finally {
      actionBusyRef.current = false;
      setBusy(false);
    }
  }
  const allowed = (x: FormAction<unknown>) => (!x.stub || showStubs()) && grants(granted, x.needs ?? []);
  const taskMenu = (a.app.recordActionMenu || def.actionMenuLabel) && !showStubs();
  const permitted = def.actions(rec, ctx).filter(allowed);
  const actions = taskMenu ? permitted.filter((x) => !x.destructive) : permitted;
  const gear = (def.gear?.(rec) ?? []).filter(allowed);
  if (taskMenu) gear.push(...permitted.filter((x) => x.destructive));
  // the save button is the primary one while a record is being written: always on a new record (UI audit MOS-UI-004,
  // FW1: before, a new Contacts / Factures fournisseurs form drew "Nouveau" filled and "Enregistrer" as a link), and
  // on a changed one in the apps with the task menu (as the Devis form). Not in the replica build (its own reference).
  // D23, phone: a changed employee gets the worded Enregistrer pinned at the bottom (sticky-action.css), in place of the cloud icon.
  const pinSave = phone && !showStubs() && def.key === 'employes.form' && !isNew && dirty;
  const savingForm = pinSave || (taskMenu ? isNew || dirty : isNew && !showStubs());
  const createLabel = isNew && def.createLabelKey && !showStubs() ? label(def.createLabelKey) : null;
  const saveLabel = createLabel ?? t('form.save');
  const primary = savingForm ? null : actions.find((x) => x.primary) ?? (def.markedPrimaryOnly ? null : actions.find((x) => !x.destructive || showStubs()));
  // B12, phone: the bar keeps the pinned button and one other; the rest go to the "Actions" menu, so the record starts higher.
  const main = primary ?? actions.find((x) => x.primary);
  const second = actions.find((x) => x !== main && x.keepOnPhone) ?? actions.find((x) => x !== main);
  const overflow = phone && !showStubs() ? actions.filter((x) => x !== main && x !== second) : [];
  const barActions = actions.filter((x) => !overflow.includes(x));
  const menuActions = [...overflow, ...gear];
  const locked = (x: FormAction<unknown>) => readOnly && writes(x);
  const title = def.title(rec) ?? t('form.newTitle');
  const savedDraft = rec && !dirty && !showStubs() ? def.savedDraft?.(rec) : null;
  const breadcrumb = savedDraft ? label(savedDraft.status) : title;
  const banner = rec && def.banner ? def.banner(rec, ctx) : null;
  const ribbon = rec && def.ribbon ? def.ribbon(rec) : null;
  const stopped = rec ? actions.find((x) => x.blocked?.when(rec, ctx)) : undefined;
  const blocked = stopped?.blocked ? { id: stopped.id, whyId: `blocked-${stopped.id}`, why: <stopped.blocked.Why id={`blocked-${stopped.id}`} /> } : null;
  // a refusal said in plain words asks for a correction: the "watch" triangle, not the red square (EPI-014). It is written at the top
  // of the form; the button pressed can be far below, or in a bar that does not scroll: the message is brought into view.
  const seeLatest = async () => {
    if (dirtyRef.current) discard();
    setFailure(null);
    await refreshAfterWrite(queryClient, def.refresh);
  };
  const failureBox = rec !== null && draftChanged(failure)
    ? <DraftChanged to={`${listPath}/${encodeURIComponent(def.recordId(rec))}`} typed={dirty} busy={busy} onReload={() => void seeLatest()} />
    : failure !== null && <ErrorState error={failure} message={failureText ?? undefined} shape={failureText ? 'warn' : undefined} reveal />;
  // the question answered yes: run the action asked about
  const answerYes = () => {
    const x = asking;
    setAsking(null);
    if (x) void run(x);
  };
  // 1608: a window works on the saved record: what is typed is saved first, and the window opens on the record read again
  const openWindow = async (x: FormAction<unknown>) => {
    const read = opened() as { revision?: string };
    const saves = dirtyRef.current && openedRef.current !== null;
    if (saves && !(await save())) return;
    setOpensAfter(saves && expectedOf(read).expectedRevision !== (rec as { revision?: string }).revision ? rec : null);
    forgetSave(read);
    setDialogFor(x);
  };
  // the click on a button: its own dialog, a question first, or run it
  const press = (x: FormAction<unknown>) => {
    if (actionBusyRef.current || (rec !== null && x.blocked?.when(rec, ctx))) return;
    // also with nothing changed: "Confirmer" must not go on with the date from before the mistyped one
    if (badDateIn(root.current)) return;
    setDialogFor(null);
    if (x.dialog) void openWindow(x);
    else if (x.confirm && (!x.confirmWhen || (rec !== null && x.confirmWhen(rec, current)))) setAsking(x);
    else void run(x);
  };
  const sheetBadge = rec && def.sheetBadge ? def.sheetBadge(rec) : null;
  const titleChip = rec && def.titleChip ? def.titleChip(rec) : null;
  // a confirm dialog's texts may name the record (e.g. "Annuler la commande BC-… de … ?")
  const ask = (key: Parameters<typeof label>[0]) => (asking?.confirm?.values && rec ? (i18n.t as unknown as (k: string, v: Record<string, string>) => string)(key, asking.confirm.values(rec)) : label(key));
  const ids = (location.state as { ids?: unknown } | null)?.ids;
  // the list the person came from. Opened without one (an address, a card, a link) there is nothing true to count, so
  // no pager; a new record has none either. The replica keeps the reference's "1 / 1" (catalogue V-03-devis).
  const pagerIds = Array.isArray(ids) ? (ids as string[]) : rec && showStubs() ? [def.recordId(rec)] : null;
  const index = rec && pagerIds ? pagerIds.indexOf(def.recordId(rec)) : -1;
  const go = (i: number) => pagerIds && a.openRecordFrom(pagerIds[(i + pagerIds.length) % pagerIds.length]!, pagerIds);
  const parent = a.crumbs[0];
  const seen = (x: { stub?: boolean | undefined }) => !x.stub || showStubs();
  // a link to a screen the person may not open is drawn without it
  const canDiscuss = !!def.chatter && grants(granted, def.chatterNeeds ?? []);
  const smart = rec && def.smartButtons ? def.smartButtons(rec)
    .filter(b => seen(b) && (!b.attachments || (canDiscuss && granted.has('drive.view'))))
    .map((b) => linkAllowed(b, granted)) : [];
  const openDocuments = () => {
    // the reading page has no thread: its documents are in the full form
    showDetails(true);
    setDocsOpen(true);
    root.current?.querySelector('.o-chatter')?.scrollIntoView?.({ block: 'nearest' });
  };
  const more = rec && def.smartMore ? def.smartMore(rec).filter(seen).map((b) => linkAllowed(b, granted)) : [];
  // a field the person may not see (e.g. Coût without costs.view) is not drawn; stubs only in the replica build
  const shownField = (f: FieldDef<unknown, unknown>) => seen(f) && grants(granted, f.needs ?? []) && !(f.hidden?.(rec) ?? false);
  const tabs = def.tabs.filter((x) => seen(x) && grants(granted, x.needs ?? []) && (x.when?.(rec) ?? true));
  const openTab = tabs.find((x) => x.id === tab && !x.stub);
  const fieldGroups = (groups: FieldDef<unknown, unknown>[][], first: boolean) => (
    <div key={discards} className="o-sheet__groups">
      {groups.map((group, gi) => (
        <div key={gi} className="o-sheet__group">
          {first && !showStubs() && def.groupLabels?.[gi] && <h2 className="o-sheet__group-title">{label(def.groupLabels[gi])}</h2>}
          {group.filter(shownField).map((f, fi) => (
            // a new record opens with its first field focused, as the reference (V-04: Client, teal underline)
            <FieldRow key={f.id} def={f} draft={current} rec={rec} editable={editable} error={errors[f.id]} blocked={`${f.id}!` in errors} onChange={change} focusOnArrival={first && isNew && gi === 0 && fi === 0} />
          ))}
        </div>
      ))}
    </div>
  );

  const bureau = bureauView();
  const totals = openTab && (openTab.panel && rec !== null || openTab.left || openTab.right) || tabs.length === 0
    ? [] : (def.totals?.(rec, current, ctx) ?? []).map(x => ({ ...x, name: x.text ?? label(x.labelKey) }));
  const totalsOnlyLabel = openTab?.totalsOnlyLabel?.(rec);
  const summary = bureau && !!def.totals && !totalsOnlyLabel;
  const [details, showDetails] = useState(false);
  // A saved document that is no longer edited opens on its reading page, by a click in a list and by its address
  // alike; "Détails et historique" opens the full form. A draft opens in the full form, ready to edit, both ways.
  // Decided once, when the record opens: confirming there does not swap the screen.
  // Phone: the full-screen page from a list only, drafts too.
  const listed = Array.isArray(ids) && index >= 0;
  const [asPage] = useState(() => !!rec && !def.canEdit(rec));
  const readDocument = bureau && !!def.document && !details && !!rec && (phone ? listed : asPage)
    && (def.document.canReviewLines?.(rec) ?? true);
  // "Actions" has one look on a computer; a phone keeps the gear unless the menu holds more than the usual
  const namedActions = taskMenu || overflow.length > 0 || (!showStubs() && !phone);
  const showActionLabels = !showStubs() && ['achats', 'ventes', 'comptabilite', 'contacts', 'crm'].includes(a.app.id);
  // the state marks of a sheet: the same on the full form and on the reading page. The customer build draws the
  // payment (or won) mark as a status tag beside the title; the replica keeps the reference's corner ribbon.
  const corner = (<>
    {!bureau && ribbon && (
      <div className="o-ribbon" data-tone={ribbon.tone}>
        <span>
          {ribbon.tone === 'warning' && <Shape s="warn" />}
          {label(ribbon.labelKey)}
        </span>
      </div>
    )}
    {sheetBadge && (
      <span className={sheetBadge.tone ? 'o-sheet__badge o-badge' : 'o-sheet__badge'} data-tone={sheetBadge.tone}>
        {sheetBadge.icon === 'lock' && <LockIcon className="o-sheet__badge-icon" />}
        {sheetBadge.icon === 'danger' && <Shape s="danger" />}
        {label(sheetBadge.labelKey)}
      </span>
    )}
  </>);
  const paid = bureau && ribbon ? { ...ribbon, s: ribbon.s ?? (ribbon.tone === 'success' ? 'ok' as const : 'info' as const) } : null;
  const marks = [paid, titleChip].filter((m) => !!m);
  const chip = marks.length > 0 && (
    <div className="o-sheet__title-chip">
      {marks.map((m) => (
        <span key={m.labelKey} className={m === paid ? 'o-badge o-ribbon' : 'o-badge'} data-tone={m.tone} data-s={m.s}>
          {m.s && <Shape s={m.s} />}
          {label(m.labelKey)}
        </span>
      ))}
    </div>
  );
  const titleLabel = def.titleLabelKey ? label(typeof def.titleLabelKey === 'function' ? def.titleLabelKey(rec) : def.titleLabelKey) : null;
  const reading = readDocument && rec && def.document ? (
    <RecordDesk
      framed={!phone}
      corner={corner} chip={chip} heading={titleLabel}
      def={def} rec={rec} draft={current} ctx={ctx} title={savedDraft ? breadcrumb : title}
      ids={pagerIds ?? [def.recordId(rec)]} index={pagerIds ? index : 0} go={go} parent={def.document.listLabelKey ? label(def.document.listLabelKey) : parent?.label ?? ''} busy={busy}
      listPath={(location.state as { from?: string } | null)?.from ?? listPath}
      totals={totals.map(row => {
        const short = def.document?.totalLabels?.[row.labelKey];
        return short && !row.text ? { ...row, name: label(short) } : row;
      })}
      change={change} error={errors.lines}
      editable={editable && grants(granted, def.document.editNeeds)}
      primary={dirty && grants(granted, def.document.editNeeds)
        ? { id: 'save', name: t('form.save'), disabled: readOnly, run: () => void save() }
        : primary ? { id: primary.id, name: label(primary.labelKey), disabled: locked(primary), run: () => press(primary) } : null}
      blocked={dirty ? null : blocked}
      choices={[
        ...(dirty ? [{ id: 'discard', name: t('form.discard'), run: discard }] : []),
        ...[...actions.filter(x => x !== primary), ...gear].filter(x => !x.stub).map(x => ({
          id: x.id, name: x.labelAs ? <x.labelAs rec={rec} /> : label(x.labelKey), run: () => press(x), danger: x.destructive, disabled: locked(x),
        })),
      ]}
      details={() => showDetails(true)}
      related={smart.length > 0 && (
        <div className="o-desk-related">
          {smart.map((b) => <SmartButtonView key={b.id} b={b} />)}
        </div>
      )}
      notices={<>
        {readOnly && <ReadOnlyNote />}
        {failureBox}
        {banner && <p className="o-form-banner" role="status" data-tone={banner.tone}>{banner.text ?? label(banner.labelKey)}</p>}
        {def.draftNotice && <def.draftNotice draft={current} rec={rec} />}
        {def.notice && <def.notice rec={rec} />}
      </>}
    />
  ) : null;
  return (
    <div className="o-form-view" ref={root} data-bureau={bureau ? 'form' : undefined} data-form={def.key} data-action-labels={showActionLabels || undefined} data-task-menu={taskMenu || undefined} data-sticky-action={!showStubs() || undefined} data-pin-save={pinSave || undefined} data-pin-total={def.markedPrimaryOnly || undefined}>
      {reading && phone ? (
        <Suspense fallback={<Loading rows={6} />}>{reading}</Suspense>
      ) : (<>
      <ControlPanel
        start={
          <>
            {!def.createStub && !(taskMenu && isNew) && grants(granted, a.action.list?.createNeeds ?? (typeof def.editNeeds === 'function' ? def.editNeeds(null) : def.editNeeds) ?? []) ? (
              readOnly ? (
                <button type="button" className="o-btn o-btn--outline" disabled>
                  {t('new')}
                </button>
              ) : (
              <Link className={isNew && !savingForm ? 'o-btn o-btn--primary' : 'o-btn o-btn--outline'} to={def.newPath ?? `${listPath}/new`}>
                {t('new')}
              </Link>
              )
            ) : (
              showStubs() && (
                <button type="button" className="o-btn o-btn--outline" aria-disabled="true">
                  {t('new')}
                </button>
              )
            )}
            <div className="o-form-crumbs">
              {parent?.to !== undefined || !isNew ? (
                <Link className="o-form-crumbs__parent" to={(location.state as { from?: string } | null)?.from ?? listPath}>
                  {parent?.label}
                </Link>
              ) : null}
              <div className="o-form-crumbs__row">
                <span className="o-form-crumbs__current" aria-current="page" title={breadcrumb}>
                  {breadcrumb}
                </span>
                {menuActions.length > 0 && (
                  <Dropdown label={t('actions')} button={namedActions ? <><MoreIcon />{t('actions')}</> : <GearIcon />} buttonClassName={namedActions ? 'o-btn o-btn--secondary' : 'o-cp__gear'} menuClassName="o-menu">
                    {(close) => <>
                      {dirty && menuActions.some((x) => x.requiresClean) && (
                        // Said in the menu itself: a phone shows no title on a disabled entry. First in line for the keyboard and
                        // screen readers too, which never stop on the disabled entries it speaks of.
                        <div id={cleanFirstId} className="o-menu__note" role="menuitem" aria-disabled="true" tabIndex={-1} data-menu-focus="">{t('actionsMenu.saveBeforeAction')}</div>
                      )}
                      {menuActions.map((x) => (
                        <button
                          key={x.id}
                          type="button"
                          role="menuitem"
                          className="o-menu__item"
                          data-destructive={(taskMenu || overflow.includes(x)) && x.destructive || undefined}
                          aria-disabled={x.stub || undefined}
                          disabled={busy || locked(x) || (x.requiresClean && dirty)}
                          aria-describedby={x.requiresClean && dirty ? cleanFirstId : undefined}
                          onClick={() => {
                            if (x.stub) return;
                            close();
                            press(x);
                          }}
                        >
                          {x.labelAs && rec ? <x.labelAs rec={rec} /> : label(x.labelKey)}
                        </button>
                      ))}
                    </>}
                  </Dropdown>
                )}
                <span className="o-form-dirty" data-visible={dirty || isNew || undefined}>
                  <button type="button" className={savingForm ? 'o-btn o-btn--primary' : 'o-form-dirty__btn'} aria-label={saveLabel} title={saveLabel} disabled={(!dirty && !isNew) || !editable || readOnly} onClick={() => void save()}>
                    <SaveIcon />{(savingForm || showActionLabels) && saveLabel}
                  </button>
                  <button type="button" className="o-form-dirty__btn" aria-label={t('form.discard')} title={t('form.discard')} disabled={(!dirty && !isNew) || busy} onClick={discard}>
                    <RefreshIcon />{showActionLabels && <span>{t('form.discard')}</span>}
                  </button>
                </span>
              </div>
            </div>
          </>
        }
        middle={
          rec && (smart.length > 0 || more.length > 0) ? (
            <SmartButtons smart={smart} more={more} changed={dirty} onDocuments={openDocuments} />
          ) : undefined
        }
        end={
          pagerIds && index >= 0 ? (
            <nav className="o-pager" data-single={pagerIds.length <= 1 || undefined} aria-label={t('form.record', { index: index + 1, count: pagerIds.length })}>
              <span className="o-pager__value" dir="ltr">
                {t('form.record', { index: index + 1, count: pagerIds.length })}
              </span>
              <span className="o-pager__buttons">
                <button type="button" className="o-btn o-btn--secondary o-pager__btn" aria-label={t('pager.previous')} onClick={() => go(index - 1)}>
                  <ChevronIcon className="o-pager__prev" />
                </button>
                <button type="button" className="o-btn o-btn--secondary o-pager__btn" aria-label={t('pager.next')} onClick={() => go(index + 1)}>
                  <ChevronIcon />
                </button>
              </span>
            </nav>
          ) : null
        }
      />
      <div className="o-content">
        <div className="o-form-bg">
        {readOnly && <ReadOnlyNote />}
        {(steps.length > 0 || actions.length > 0 || (rec !== null && def.statusLinks !== undefined)) && (
          <Statusbar
            links={rec !== null && !busy && def.statusLinks ? <def.statusLinks rec={rec} /> : null}
            actions={barActions}
            locked={locked}
            primaryId={taskMenu || pinSave || def.onePrimary ? primary?.id ?? null : undefined}
            steps={steps}
            current={status}
            busy={busy}
            blocked={blocked}
            onAction={press}
            onStep={stepRun ? (id) => void moveTo(id) : undefined}
          />
        )}
        {failureBox}
        {banner && (
          <p className="o-form-banner" role="status" data-tone={banner.tone}>
            {banner.text ?? label(banner.labelKey)}
          </p>
        )}
        {source != null && <p role="status">{t('actionsMenu.copyOf', { name: def.title(source) ?? '' })}</p>}
        {source && typeof source === 'object' && 'pricesIncludeVat' in source && ctx.company && source.pricesIncludeVat !== ctx.company.pricesIncludeVat
          ? <p role="alert">{t('actionsMenu.reenterPrices')}</p> : null}
        {isNew && def.newIntro && <def.newIntro state={location.state} />}
        {def.draftNotice && <def.draftNotice draft={current} rec={rec} />}
        {rec !== null && def.notice && <def.notice rec={rec} />}
        {reading ? <Suspense fallback={<Loading rows={6} />}>{reading}</Suspense> : (<>
        <DocumentFrame rows={summary ? totals : null}>
        <div className="o-sheet">
          {corner}
          {def.picture && (
            <div className="o-sheet__picture" aria-hidden="true">
              {def.picture(current) === 'company' ? <BuildingIcon /> : <PersonIcon />}
            </div>
          )}
          {def.photo && <SheetPhoto src={def.photo(rec)} alt={title} />}
          {def.topRadio && <TopRadio def={def.topRadio} draft={current} rec={rec} editable={editable} onChange={change} />}
          {titleLabel !== null && <div className="o-sheet__title-label">{titleLabel}</div>}
          {(() => {
            const titleValue = def.titleField ? String(def.titleField.get(current, rec) ?? '') : '';
            const titleNode = (
              <>
                {def.titleField && editable ? (
                  <h1 className="o-sheet__title" data-title={def.wrapTitle && titleValue ? titleValue : undefined}>
                    <input
                      dir={def.wrapTitle ? 'auto' : undefined}
                      className="o-sheet__title-input"
                      aria-label={label(def.titleField.labelKey)}
                      aria-invalid={errors[def.titleField.id] ? true : undefined}
                      aria-describedby={errors[def.titleField.id] ? titleErrorId : undefined}
                      aria-required={def.titleField.required || undefined}
                      placeholder={def.titleField.placeholderKey ? label(def.titleField.placeholderKey) : undefined}
                      value={titleValue}
                      onChange={(e) => change(def.titleField!.set!(current, e.target.value))}
                    />
                  </h1>
                ) : (
                  <h1 className="o-sheet__title">
                    {titleValue || title}
                  </h1>
                )}
              </>
            );
            if (savedDraft) return (
              <div className="o-sheet__saved">
                {titleNode}
                <span className="o-badge" data-tone="info" data-s="draft" role="status"><Shape s="draft" />{breadcrumb}</span>
                <strong>{label(savedDraft.total)} <Money centimes={savedDraft.centimes} /></strong>
              </div>
            );
            return def.titleStar ? (
              <div className="o-sheet__title-row">
                {showStubs() && (
                  <span className="o-sheet__star" aria-disabled="true">
                    <StarIcon />
                  </span>
                )}
                {titleNode}
              </div>
            ) : (
              titleNode
            );
          })()}
          {chip}
          {def.titleField && errors[def.titleField.id] && (
            <div id={titleErrorId} className="o-field__error" role="alert">
              {t(`form.${errors[def.titleField.id]}` as 'form.required')}
            </div>
          )}
          {def.headerChecks && (
            <div className="o-sheet__checks">
              {def.headerChecks.filter(shownField).map((f) => (
                <HeaderCheck key={f.id} def={f} draft={current} rec={rec} editable={editable} onChange={change} />
              ))}
            </div>
          )}
          {(def.left.length > 0 || def.right.length > 0) && fieldGroups([def.left, def.right], true)}
          {tabs.length > 0 && (
          <div className="o-notebook">
            <div className="o-notebook__tabs" role="tablist" aria-label={t('form.tabs')}>
              {tabs
                .map((x) => (
                  <button
                    key={x.id}
                    type="button"
                    role="tab"
                    id={`tab-${x.id}`}
                    aria-selected={tab === x.id}
                    aria-controls={`panel-${x.id}`}
                    aria-disabled={x.stub || undefined}
                    className="o-notebook__tab"
                    onClick={() => !x.stub && setTab(x.id)}
                  >
                    {label(x.totalsOnlyLabel?.(rec) ?? x.labelKey)}
                  </button>
                ))}
            </div>
            <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="o-notebook__panel">
              {openTab?.panel && rec !== null ? (
                <openTab.panel rec={rec} />
              ) : openTab && (openTab.left || openTab.right) ? (
                fieldGroups([openTab.left ?? [], openTab.right ?? []], def.left.length === 0 && def.right.length === 0)
              ) : (
                <>
                  {def.lines && !totalsOnlyLabel && <LinesEditor def={def.lines} draft={current} editable={editable} onChange={change} error={errors.lines} ctx={ctx} />}
                  {!summary && <RecordTotals rows={totals} card={false} />}
                </>
              )}
            </div>
          </div>
          )}
        </div>
        </DocumentFrame>
        {rec !== null && def.chatter && canDiscuss && <Chatter words={def.chatterWords?.(rec)} record={def.chatter(rec)} documents={{ open: docsOpen, setOpen: setDocsOpen }} />}
        </>)}
        </div>
      </div>
      </>)}
      {emailing && rec !== null && def.preview && <EmailPreview def={def.preview} form={def} rec={rec} onClose={() => setEmailing(false)} />}
      {openDialog?.dialog && (
        <openDialog.dialog
          rec={rec}
          onClose={() => setDialogFor(null)}
          // the dialog's own follow-up (as an error dialog's `follow`): the same action, the same permission rule
          onFollow={(next) => {
            setDialogFor(null);
            if (allowed(next)) press(next);
          }}
        />
      )}
      {refusal && (
        <Dialog
          title={label(refusal.titleKey)}
          onClose={closeRefusal}
          buttons={[
            // 0732: closePrimary puts the close button ("Corriger") first, as the default; the follow-up then comes second
            ...(refusal.closePrimary && refusal.follow ? [{ label: refusal.closeKey ? label(refusal.closeKey) : t('dialog.close'), primary: true, onClick: () => closeRefusal() }] : []),
            ...(refusal.follow
              ? [
                  {
                    label: label(refusal.follow.labelKey),
                    primary: !refusal.closePrimary && !refusal.follow.destructive,
                    destructive: refusal.follow.destructive,
                    onClick: () => {
                      const next = refusal.follow!;
                      closeRefusal();
                      press(next);
                    },
                  },
                ]
              : []),
            ...(refusal.closePrimary && refusal.follow ? [] : [{ label: refusal.closeKey ? label(refusal.closeKey) : t('dialog.close'), primary: !refusal.follow, onClick: () => closeRefusal() }]),
          ]}
        >
          <p className="o-dialog__text">{label(refusal.bodyKey)}</p>
          {refusal.detail && rec !== null && (
            <refusal.detail
              rec={rec}
              error={refusalError}
              onClose={closeRefusal}
              onRetry={() => {
                const again = refusedAction;
                closeRefusal();
                if (again) void run(again);
              }}
            />
          )}
        </Dialog>
      )}
      {asking && (
        <Dialog
          title={ask(asking.confirm!.titleKey)}
          busy={busy}
          onClose={() => setAsking(null)}
          // a destructive question (UI audit MOS-UI-009, FW1) names its action, and Dialog puts the safe answer first
          buttons={[
            {
              label: asking.confirm!.confirmKey ? label(asking.confirm!.confirmKey) : asking.destructive ? label(asking.labelKey) : t('dialog.confirm'),
              primary: !asking.destructive && !asking.confirm!.danger,
              destructive: asking.destructive || asking.confirm!.danger,
              disabled: busy,
              onClick: () => answerYes(),
            },
            { label: asking.confirm!.backKey ? label(asking.confirm!.backKey) : t('dialog.cancel'), disabled: busy, onClick: () => setAsking(null) },
          ]}
        >
          <p>{ask(asking.confirm!.bodyKey)}</p>
          {(() => {
            const Detail = asking.confirm!.detail;
            return Detail && rec !== null ? <Detail rec={rec} dirty={dirty} draft={draft} /> : null;
          })()}
        </Dialog>
      )}
      {blocker.state === 'blocked' && (
        <Dialog
          title={t('leave.title')}
          busy={busy}
          onClose={() => answerLeave('reset')}
          buttons={[
            {
              label: createLabel ?? t('leave.save'),
              primary: true,
              disabled: busy,
              onClick: () => {
                if (actionBusyRef.current) return;
                void save(true).then((ok) => answerLeave(ok ? 'proceed' : 'reset'));
              },
            },
            {
              label: t('leave.discard'),
              destructive: true,
              disabled: busy,
              onClick: () => {
                if (actionBusyRef.current) return;
                dirtyRef.current = false;
                setDraft(null);
                answerLeave('proceed');
              },
            },
            { label: t('leave.stay'), disabled: busy, onClick: () => answerLeave('reset') },
          ]}
        >
          <p>{t('leave.body')}</p>
        </Dialog>
      )}
    </div>
  );
}

/** The radio row above a partner's name (K-10 / K-11: Particulier / Société); read-only shows the chosen one. */
function TopRadio({ def, draft, rec, editable, onChange }: { def: NonNullable<AnyForm['topRadio']>; draft: unknown; rec: unknown; editable: boolean; onChange: (d: unknown) => void }) {
  const label = useLabel();
  const options = def.useOptions?.(draft) ?? [];
  const value = def.get(draft, rec);
  const ro = !editable || !def.set || (def.readOnly?.(rec) ?? false);
  return (
    <div className="o-sheet__radio" role="radiogroup" aria-label={label(def.labelKey)}>
      {options.map((o) => (
        <label key={o.value} className="o-radio">
          <input type="radio" name={`top-${def.id}`} value={o.value} checked={value === o.value} disabled={ro} onChange={() => onChange(def.set!(draft, o.value))} />
          {o.label}
        </label>
      ))}
    </div>
  );
}

const SMART_ICONS: Record<SmartButton['icon'], (p: { className?: string }) => ReactElement> = {
  truck: TruckIcon,
  sales: SalesIcon,
  invoice: InvoiceIcon,
  document: InvoiceIcon,
  inout: InOutIcon,
  flask: FlaskIcon,
  swap: SwapIcon,
};

/**
 * The record bar stays on one line: on a computer, the smart buttons that would wrap, or squeeze the record's name,
 * fold from the last one into "More" (a changed record gives their room to Save and Discard).
 */
function SmartButtons({ smart, more, changed, onDocuments }: { smart: SmartButton[]; more: SmartButton[]; changed: boolean; onDocuments: () => void }) {
  const { t } = useTranslation('views');
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [fold, setFold] = useState({ for: '', n: 0 });
  useEffect(() => {
    const bar = box.current?.closest('.o-cp');
    if (!bar || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([e]) => setWidth(Math.round(e?.contentRect.width ?? 0)));
    observer.observe(bar);
    return () => observer.disconnect();
  }, []);
  const key = `${width} ${changed} ${smart.map((b) => `${b.id} ${b.number ?? b.count}`).join()}`;
  const n = fold.for === key ? fold.n : 0;
  // After every render on purpose (the record's name is read from the page); it stops at n = smart.length.
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || n >= smart.length || showStubs() || !window.matchMedia?.('(width >= 64em)').matches) return;
    const first = el.firstElementChild as HTMLElement | null;
    const wraps = [...el.children].some((k) => (k as HTMLElement).offsetTop !== first?.offsetTop);
    const name = el.closest('.o-cp')?.querySelector<HTMLElement>('.o-form-crumbs__current');
    // 240 px holds about thirty letters: a longer name may end with "…", a shorter room may not
    const cut = !!name && name.clientWidth < 240 && name.scrollWidth > name.clientWidth + 1;
    if (wraps || cut) setFold({ for: key, n: n + 1 });
  });
  const folded = [...smart.slice(smart.length - n), ...more];
  return (
    <div className="o-smart-buttons" ref={box}>
      {smart.slice(0, smart.length - n).map((b) => (
        <SmartButtonView key={b.id} b={b} onDocuments={onDocuments} />
      ))}
      {folded.length > 0 && (
        <Dropdown
          label={t('form.more')}
          button={
            <>
              {t('form.more')}
              <CaretDownIcon className="o-smart__caret" />
            </>
          }
          buttonClassName="o-smart o-smart--more"
          menuClassName="o-menu o-smart__menu"
        >
          {() => folded.map((b) => <SmartButtonView key={b.id} b={b} menu onDocuments={onDocuments} />)}
        </Dropdown>
      )}
    </div>
  );
}

/** A smart button (catalogue V-03 / V-11): icon, label, then the count (or the document's number) or a second label; stubs and inert ones do nothing. */
function SmartButtonView({ b, menu = false, onDocuments }: { b: SmartButton; menu?: boolean; onDocuments?: () => void }) {
  const label = useLabel();
  const Icon = SMART_ICONS[b.icon];
  const location = useLocation();
  const value = b.number ?? b.count;
  if (b.to)
    return (
      // the opened record's breadcrumb leads back here
      <Link className={menu ? 'o-menu__item o-smart o-smart--menu' : b.count === null || b.fit ? 'o-smart o-smart--fit' : 'o-smart'} role={menu ? 'menuitem' : undefined} to={b.to} state={{ searchCaption: b.searchCaption, from: `${location.pathname}${location.search}` }}>
        <Icon className="o-smart__icon" />
        <span className="o-smart__text">
          <span className="o-smart__label">{label(b.labelKey)}</span>
          {value !== null && <span className="o-smart__value">{value}</span>}
        </span>
      </Link>
    );
  return (
    <button type="button" className={menu ? 'o-menu__item o-smart o-smart--menu' : b.count === null || b.fit ? 'o-smart o-smart--fit' : 'o-smart'} role={menu ? 'menuitem' : undefined} aria-disabled={b.inert || b.stub || undefined}
      onClick={b.attachments && !b.inert && !b.stub ? onDocuments : undefined}>
      <Icon className="o-smart__icon" />
      <span className="o-smart__text">
        <span className="o-smart__label">{label(b.labelKey)}</span>
        {b.label2Key ? <span className="o-smart__label">{label(b.label2Key)}</span> : value !== null && <span className="o-smart__value">{value}</span>}
      </span>
    </button>
  );
}

/** The record's photo box at the top end (catalogue V-11); a file that cannot be read shows the empty box. */
function SheetPhoto({ src, alt }: { src: string | null; alt: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className="o-sheet__photo">
      {src && !failed ? <img className="o-sheet__photo-img" src={src} alt={alt} onError={() => setFailed(true)} /> : <CameraPlusIcon className="o-sheet__photo-art" />}
    </div>
  );
}

/** One checkbox of the row under the title (catalogue V-11: "Peut être vendu" ...); label after the box. */
function HeaderCheck({ def, draft, rec, editable, onChange }: { def: FieldDef<unknown, unknown>; draft: unknown; rec: unknown; editable: boolean; onChange: (d: unknown) => void }) {
  const label = useLabel();
  const ro = !editable || !def.set || def.stub === true || (def.readOnly?.(rec) ?? false);
  return (
    <label className="o-sheet__check" data-stub={def.stub || undefined}>
      <input type="checkbox" className="o-check" checked={def.get(draft, rec) === true} disabled={ro} aria-disabled={def.stub || undefined} onChange={(e) => def.set && onChange(def.set(draft, e.target.checked))} />
      {label(def.labelKey)}
    </label>
  );
}
