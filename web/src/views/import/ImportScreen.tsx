// "Importer" (plan 2026-11-19 §6): one screen, four steps as Odoo's import — Fichier (drop zone, model file,
// limits) -> Colonnes (each file column with its first values and a dropdown of our fields; suggested ones
// pre-filled; required ones missing in red; the target's options) -> Test (progress, counts, the lines with
// "erreurs seulement", the refused lines file) -> Import (PIN, progress, result, back to the list).
// The job id is made when the screen opens (ImportRoute) and reused on every retry; buttons lock on the
// first click (the money-dialog rule, apps/comptabilite/money.tsx). Nothing here computes an amount or
// converts a date: counts, lines and messages are the server's.
import '../../i18n/ns/views';
import { importsCancel, importsGet, importsRows, importsSetMapping, importsTargets, isFieldSatisfied, locationsList, tendersGet, vatRates, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { i18n } from '../../i18n';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { StartNumberAfterImport } from '../../apps/invoice-start';
import { useSession } from '../../auth/session';
import { DateInput } from '../form/DateInput';
import { moneyInput, parseMoney } from '../form/parse';
import { Pager } from '../Pager';
import { ErrorState, Loading } from '../states/states';
import {
  chooseField,
  choicesFromMapping,
  chunkLoop,
  columnSample,
  countOf,
  downloadUrl,
  formatCount,
  IMPORT_OPTIONS,
  importableCount,
  lineMessage,
  mappingFromChoices,
  missingOptions,
  mappingWarning,
  missingRequired,
  invalidOptions,
  optionsToSend,
  problemKey,
  progressPercent,
  progressText,
  recallUpload,
  recordOptionKey,
  startingOptions,
  withFileName,
  refusalSentence,
  rememberUpload,
  reportUrl,
  sendChunk,
  shownCells,
  shownCounts,
  stepOfStatus,
  suggestMapping,
  templateUrl,
  unimportedReason,
  uploadFile,
  type Cell,
  type ChunkAnswer,
  type ColumnChoice,
  type FileInfo,
  type LoopEnd,
  type OptionField,
  type Phase,
  type Reparse,
  type Step,
  type Tally,
  type TargetMeta,
  type UploadAnswer,
} from './logic';
import '../form/form.css';
import '../list/list.css';
import './import.css';
import { tk } from './text';


type Job = OpOutput<typeof importsGet>;
const fieldLabel = (f: TargetMeta['fields'][number]) => i18n.language === 'ar' && f.labelAr ? f.labelAr : f.labelFr;

/**
 * The second click of a double click (detail 2) is dropped: a fast test can put "Importer" under the mouse in
 * the place of "Tester" before the second click lands, and that click must not start the import.
 */
function once(e: MouseEvent<HTMLButtonElement>, fn: () => void): void {
  if (e.detail > 1) return;
  fn();
}

interface JobState {
  status: Job['status'] | null;
  fileName: string;
  headers: string[];
  sample: Cell[][];
  rowCount: number;
  nextRow: number;
  counts: Record<string, number>;
  mappingHash: string | null;
  cellsPurged: boolean;
  /** The sheet read (xlsx) and the file's header line, as the server stored them. */
  sheetName: string | null;
  headerRow: number;
  fileNotes: NonNullable<Job['fileNotes']>;
}

const EMPTY_JOB: JobState = { status: null, fileName: '', headers: [], sample: [], rowCount: 0, nextRow: 0, counts: {}, mappingHash: null, cellsPurged: false, sheetName: null, headerRow: 1, fileNotes: [] };

/** What the result lines say beyond the counts (BUG-10): lines that write nothing, read once a phase ends. */
interface Tallies {
  check: Tally;
  runSkipped: number;
}

export interface ImportScreenProps {
  jobId: string;
  target: string;
  /** The record the import was opened on (price list, tender): its id fills the target's record option. */
  recordId?: string | undefined;
  /** Where "Retour" leads (the list with its filters). */
  backTo: string;
  /** A fresh job (another file): the route makes a new id. */
  onNewJob: () => void;
  /** A new history entry has no server job until its first upload attempt. */
  onFirstUpload?: () => void;
}

/** Loads the targets and the job (404 = not uploaded yet), then the steps. */
export function ImportScreen(props: ImportScreenProps) {
  const targets = useOp(importsTargets, {});
  // Keep the upload steps mounted when the route becomes resumable. A reload reads the new history state.
  const [resume] = useState(() => !props.onFirstUpload);
  const job = useOp(importsGet, { jobId: props.jobId }, { enabled: resume });
  const jobMissing = job.isError && job.error instanceof ApiFailure && job.error.status === 404;
  if (targets.isPending || (resume && job.isPending)) return <Loading rows={6} />;
  if (targets.isError) return <ErrorState error={targets.error} onRetry={() => void targets.refetch()} />;
  if (job.isError && !jobMissing) return <ErrorState error={job.error} onRetry={() => void job.refetch()} />;
  const loaded = jobMissing ? null : (job.data ?? null);
  const meta = targets.data.find((m) => m.key === (loaded?.target ?? props.target));
  if (!meta) return <ImportMessage text={tk('notAllowed')} backTo={props.backTo} />;
  return <ImportSteps key={props.jobId} {...props} meta={meta} job={loaded} />;
}

function ImportMessage({ text, backTo, children }: { text: string; backTo: string; children?: ReactNode }) {
  return (
    <div className="o-import" role="status">
      <p className="o-import__note">{text}</p>
      <div className="o-import__buttons">
        {children}
        <Link className="o-btn o-btn--secondary" to={backTo}>
          {tk('back')}
        </Link>
      </div>
    </div>
  );
}

function initialOptions(meta: TargetMeta, job: Job | null, recordId: string | undefined): Record<string, unknown> {
  const recordKey = recordOptionKey(meta.key);
  const base: Record<string, unknown> = meta.key === 'items'
    ? { createMissingUnits: true, ...job?.options }
    : { ...startingOptions(meta.key), ...job?.options };
  if (recordKey && recordId && base[recordKey] === undefined) base[recordKey] = recordId;
  return base;
}

function ImportSteps({ jobId, recordId, backTo, onNewJob, onFirstUpload, meta, job }: ImportScreenProps & { meta: TargetMeta; job: Job | null }) {
  const { t } = useTranslation('views');
  const client = useApiClient();
  const session = useSession();
  const queryClient = useQueryClient();
  const [state, setState] = useState<JobState>(() =>
    job
      ? {
          status: job.status,
          fileName: job.fileName,
          headers: job.headers,
          sample: job.sample,
          rowCount: job.rowCount,
          nextRow: job.nextRow,
          counts: job.counts,
          mappingHash: job.mappingHash,
          cellsPurged: job.cellsPurged,
          sheetName: job.sheetName,
          headerRow: job.headerRow,
          fileNotes: job.fileNotes ?? [],
        }
      : EMPTY_JOB,
  );
  // the file and what the server found in it, while this tab still has it (another sheet / header line)
  const [fileInfo, setFileInfo] = useState<FileInfo | null>(() => recallUpload(jobId)?.info ?? null);
  const [problemText, setProblemText] = useState<string | null>(null);
  const [tallies, setTallies] = useState<Tallies | null>(job?.summary ?? null);
  const [step, setStep] = useState<Step | 'closed'>(() => (job?.cellsPurged && job.status !== 'done' ? 'closed' : stepOfStatus(job?.status ?? null)));
  const [choices, setChoices] = useState<ColumnChoice>(() => {
    if (!job) return [];
    const stored = Object.keys(job.mapping).length > 0 ? job.mapping : suggestMapping(meta, job.headers);
    return choicesFromMapping(meta, job.headers.length, stored);
  });
  const [selectedOptions, setOptions] = useState<Record<string, unknown>>(() => initialOptions(meta, job, recordId));
  const hasVat = meta.key === 'items' && meta.fields.some((field) => field.key === 'vatRate');
  const rates = useOp(vatRates, {}, { enabled: hasVat && step === 'columns' });
  const activeRates = hasVat ? (rates.data ?? []).filter((r) => r.active).map((r) => r.rateBp) : [];
  // Saved options can predate a permission change. Only a visible field contributes its rate.
  const { defaultVatRateBp: savedRate, ...optionsWithoutVat } = selectedOptions;
  const preferredRate = activeRates.includes(2000) ? 2000 : activeRates[0];
  const rate = typeof savedRate === 'number' && activeRates.includes(savedRate) ? savedRate : preferredRate;
  const options = rate === undefined ? optionsWithoutVat : { ...optionsWithoutVat, defaultVatRateBp: rate };
  // one action at a time: a ref (a double click sends one request) and its visible twin
  const acting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState<Phase | null>(null);
  const stop = useRef(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [paused, setPaused] = useState<'pin_cancelled' | 'stopped' | 'failed' | null>(null);
  const [refused, setRefused] = useState(false);

  async function lock(fn: () => Promise<void>) {
    if (acting.current) return;
    acting.current = true;
    setBusy(true);
    setProblem(null);
    setProblemText(null);
    try {
      await fn();
    } catch (e) {
      setProblem(problemKey(e));
      setProblemText(refusalSentence(e));
    } finally {
      acting.current = false;
      setBusy(false);
    }
  }

  const onChunk = (a: ChunkAnswer) => {
    if (a.summary) setTallies(a.summary);
    setState((s) => ({ ...s, status: a.status, nextRow: a.nextRow, rowCount: a.rowCount, counts: a.counts, fileNotes: a.fileNotes ?? [] }));
  };

  async function loop(phase: Phase, fromRow: number, hash: string | null): Promise<LoopEnd> {
    stop.current = false;
    setRunning(phase);
    setPaused(null);
    try {
      return await chunkLoop({
        phase,
        fromRow,
        send: (from) => sendChunk(client, session.transport, jobId, phase, from, hash),
        onChunk,
        askPin: () => session.requestStepUp(),
        stopped: () => stop.current,
      });
    } finally {
      setRunning(null);
      void queryClient.invalidateQueries({ queryKey: [importsRows.name] });
      void queryClient.invalidateQueries({ queryKey: [importsGet.name] });
    }
  }

  function settle(end: LoopEnd) {
    if (end.kind === 'paused') setPaused(end.reason);
    if (end.kind === 'failed') {
      setPaused('failed');
      setProblem(problemKey(end.error));
    }
  }

  // the test goes on by itself after a reload (a dry run writes nothing); an import waits for a click
  const resumed = useRef(false);
  useEffect(() => {
    if (resumed.current || !job || job.status !== 'checking') return;
    resumed.current = true;
    void lock(async () => settle(await loop('check', job.nextRow, null)));
    // once, on the job as it was loaded
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** The file as the server read it: back to the columns, the suggested ones chosen. */
  function uploaded(file: File, a: UploadAnswer) {
    rememberUpload(jobId, file, a);
    setFileInfo(recallUpload(jobId)?.info ?? null);
    setState({ ...EMPTY_JOB, status: 'uploaded', fileName: file.name, headers: a.headers, sample: a.sample, rowCount: a.rowCount, sheetName: a.sheetName, headerRow: a.headerRow });
    setChoices(choicesFromMapping(meta, a.headers.length, a.suggested));
    setTallies(null);
    setRefused(false);
    setPaused(null);
    setStep('columns');
  }

  async function upload(file: File) {
    await lock(async () => {
      onFirstUpload?.();
      uploaded(file, await uploadFile(client, session.transport, { id: jobId, target: meta.key, file }));
    });
  }

  /**
   * The same file read again: another sheet (its header found anew) or another header line (same sheet), on
   * this same job (0219 `repick`): the server re-reads and re-stages it in place, so none of the 20 uploads of
   * the day is used. The choice is stored on the job: a reload shows it (imports.get).
   */
  async function reparse(r: Reparse) {
    const kept = recallUpload(jobId);
    if (!kept) return;
    await lock(async () => {
      uploaded(kept.file, await uploadFile(client, session.transport, { id: jobId, target: meta.key, file: kept.file, repick: true, ...r }));
      void queryClient.invalidateQueries({ queryKey: [importsGet.name] });
    });
  }

  async function test() {
    await lock(async () => {
      const out = await client.callOp(importsSetMapping, { jobId, mapping: mappingFromChoices(meta, choices), options: optionsToSend(meta.key, withFileName(meta.key, options, state.fileName)) });
      setState((s) => ({ ...s, mappingHash: out.mappingHash, status: 'mapped', nextRow: 0, counts: {}, fileNotes: [] }));
      setTallies(null);
      setRefused(false);
      setStep('test');
      settle(await loop('check', 0, null));
    });
  }

  async function resumeCheck() {
    await lock(async () => settle(await loop('check', state.nextRow, null)));
  }

  async function runImport(fromRow: number) {
    const hash = state.mappingHash;
    if (!hash) return;
    await lock(async () => {
      setStep('import');
      setRefused(false);
      const end = await loop('run', fromRow, hash);
      if (end.kind === 'refused') {
        setRefused(true);
        setStep('test');
      } else {
        settle(end);
        // nothing started (refused, PIN closed, network): the job is still tested, back to the Test step
        const status = end.last?.status ?? state.status;
        if (end.kind !== 'done' && status !== 'importing' && status !== 'done') setStep('test');
      }
      if (end.kind === 'done') void queryClient.invalidateQueries();
    });
  }

  async function changeFile() {
    await lock(async () => {
      if (state.status !== null) await client.callOp(importsCancel, { jobId });
      onNewJob();
    });
  }

  const missing = missingRequired(meta, choices);
  const optionsMissing = missingOptions(meta.key, options);
  const optionsInvalid = invalidOptions(meta.key, options);
  const steps: Step[] = ['file', 'columns', 'test', 'import'];

  let body: ReactNode;
  if (step === 'closed')
    body = (
      <ImportMessage text={tk(state.status === 'cancelled' ? 'closed.cancelled' : 'closed.expired')} backTo={backTo}>
        <button type="button" className="o-btn o-btn--primary" onClick={onNewJob}>
          {tk('newImport')}
        </button>
      </ImportMessage>
    );
  else if (step === 'file') body = <FileStep meta={meta} busy={busy} onFile={(f) => void upload(f)} />;
  else if (step === 'columns')
    body = (
      <ColumnsStep
        meta={meta}
        busy={busy}
        source={{ sheetName: state.sheetName, headerRow: state.headerRow, info: fileInfo }}
        onReparse={(r) => void reparse(r)}
        headers={state.headers}
        sample={state.sample}
        choices={choices}
        onChoose={(col, field) => setChoices((c) => chooseField(c, col, field))}
        activeRates={activeRates}
        options={options}
        onOption={(key, v) => setOptions((o) => ({ ...o, [key]: v }))}
        missing={missing.map(fieldLabel)}
      />
    );
  else
    body = (
      <ProgressStep
        jobId={jobId}
        meta={meta}
        phase={step === 'import' ? 'run' : 'check'}
        state={state}
        running={running}
        refused={refused}
        tallies={tallies}
      />
    );

  const errorCount = countOf(state.counts, 'error');
  const reportable = errorCount + countOf(state.counts, 'warning') > 0;
  const importable = importableCount(state.counts, state.rowCount, meta.partial, tallies?.check);
  const totalMismatch = state.fileNotes.find((n) => n.code === 'totals_mismatch');
  const noValidRows = state.status === 'checked' && importable === 0;

  let buttons: ReactNode = null;
  if (running)
    buttons = (
      <button type="button" className="o-btn o-btn--secondary" onClick={() => (stop.current = true)}>
        {tk('stop')}
      </button>
    );
  else if (step === 'columns')
    buttons = (
      <>
        <button type="button" className="o-btn o-btn--primary" disabled={busy || (hasVat && !rates.data) || missing.length > 0 || optionsMissing.length > 0 || optionsInvalid.length > 0} onClick={(e) => once(e, () => void test())}>
          {tk('test')}
        </button>
        <button type="button" className="o-btn o-btn--secondary" disabled={busy} onClick={() => void changeFile()}>
          {tk('changeFile')}
        </button>
        {hasVat && rates.isError && <button type="button" className="o-btn o-btn--secondary" onClick={() => void rates.refetch()}>{tk('retryVatRates')}</button>}
      </>
    );
  else if (step === 'test')
    buttons = (
      <>
        {state.status === 'checking' ? (
          <button type="button" className="o-btn o-btn--primary" disabled={busy} onClick={(e) => once(e, () => void resumeCheck())}>
            {tk('resumeTest')}
          </button>
        ) : (
          <button type="button" className="o-btn o-btn--primary" disabled={busy || Boolean(totalMismatch) || state.status !== 'checked' || importable === 0} onClick={(e) => once(e, () => void runImport(0))}>
            {meta.partial ? tk('importValid', { count: importable }) : tk('importAll', { count: importableCount({}, state.rowCount, true, tallies?.check) })}
          </button>
        )}
        <button type="button" className="o-btn o-btn--secondary" disabled={busy} onClick={() => setStep('columns')}>
          {tk('editColumns')}
        </button>
        {reportable && state.status === 'checked' && (
          <button type="button" className="o-btn o-btn--secondary" onClick={() => downloadUrl(reportUrl(jobId))}>
            {tk('downloadRefused')}
          </button>
        )}
      </>
    );
  else if (step === 'import')
    buttons =
      state.status === 'done' ? (
        <>
          <Link className="o-btn o-btn--primary" to={backTo}>
            {tk('backToList')}
          </Link>
          {reportable && (
            <button type="button" className="o-btn o-btn--secondary" onClick={() => downloadUrl(reportUrl(jobId))}>
              {tk('downloadRefused')}
            </button>
          )}
        </>
      ) : (
        <button type="button" className="o-btn o-btn--primary" disabled={busy} onClick={(e) => once(e, () => void runImport(state.nextRow))}>
          {tk('resumeImport')}
        </button>
      );

  return (
    <div className="o-import" data-step={step}>
      {step !== 'closed' && (
        <div className="o-statusbar o-import__bar">
          <div className="o-statusbar__buttons">{buttons}</div>
          <ol className="o-statusbar__steps" aria-label={steps.map((s) => tk(`steps.${s}`)).join(' / ')}>
            {steps.map((s) => (
              <li key={s} className="o-statusbar__step" aria-current={s === step ? 'step' : undefined}>
                {tk(`steps.${s}`)}
              </li>
            ))}
          </ol>
        </div>
      )}
      <h2 className="o-import__title">
        {t('import.title', { target: i18n.language === 'ar' && meta.labelAr ? meta.labelAr : meta.labelFr })}
        {state.fileName && <span className="o-import__file o-import__dash">{state.fileName}</span>}
      </h2>
      {problem && (
        <p className="o-import__problem" role="alert">
          {problemText ?? tk(`errors.${problem}`)}
        </p>
      )}
      {step === 'columns' && optionsMissing.length > 0 && (
        <p className="o-import__missing">{tk('requiredOptions', { fields: optionsMissing.map((o) => tk(`options.${meta.key}.${o.key}`)).join(', ') })}</p>
      )}
      {step === 'test' && totalMismatch && <p className="o-import__problem" role="alert">{totalMismatch.params ? tk('eligibleTotalMismatch', totalMismatch.params) : tk('unverifiedTotal')}</p>}
      {step === 'test' && noValidRows && (meta.partial || errorCount === 0) && <p className="o-import__note">{tk('noValidRows')}</p>}
      {paused === 'pin_cancelled' && (
        <p className="o-import__note" role="status">
          {tk('pausedPin')}
        </p>
      )}
      {paused === 'stopped' && (
        <p className="o-import__note" role="status">
          {tk('pausedStop')}
        </p>
      )}
      {body}
    </div>
  );
}

// ---- Fichier -----------------------------------------------------------------------------------------------

function FileStep({ meta, busy, onFile }: { meta: TargetMeta; busy: boolean; onFile: (f: File) => void }) {
  const inputId = useId();
  const [over, setOver] = useState(false);
  const [chosen, setChosen] = useState<File | null>(null);
  const pick = (f: File | undefined | null) => {
    if (!f) return;
    setChosen(f);
    onFile(f);
  };
  const required = meta.fields.filter((f) => f.required).map(fieldLabel);
  return (
    <div className="o-import__file-step">
      <div
        className="o-import__drop"
        data-over={over || undefined}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          if (!busy) pick(e.dataTransfer.files[0]);
        }}
      >
        <p className="o-import__drop-text">{tk('file.drop')}</p>
        <label className="o-btn o-btn--primary o-import__pick" htmlFor={inputId} aria-disabled={busy || undefined}>
          {busy ? tk('file.sending') : chosen ? tk('file.retry') : tk('file.choose')}
          <input
            id={inputId}
            className="o-import__input"
            type="file"
            accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
            aria-label={tk('file.choose')}
            disabled={busy}
            onChange={(e) => {
              pick(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </label>
        {chosen && !busy && (
          <button type="button" className="o-btn o-btn--link" onClick={() => onFile(chosen)}>
            {tk('file.sendAgain', { name: chosen.name })}
          </button>
        )}
      </div>
      <div className="o-import__help">
        <button type="button" className="o-btn o-btn--secondary" onClick={() => downloadUrl(templateUrl(meta.key))}>
          {tk('file.template')}
        </button>
        <ul className="o-import__limits">
          <li>{tk('file.formats')}</li>
          <li>{tk('file.limits', { count: meta.maxRows, rows: formatCount(meta.maxRows) })}</li>
          {!meta.partial && <li>{tk('file.allOrNothing')}</li>}
          {required.length > 0 && <li>{tk('file.required', { fields: required.join(', ') })}</li>}
        </ul>
      </div>
    </div>
  );
}

// ---- Colonnes ----------------------------------------------------------------------------------------------

interface Source {
  sheetName: string | null;
  headerRow: number;
  /** Null after a reload: the file is no longer in the tab, nothing can be read again. */
  info: FileInfo | null;
}

/**
 * Where the columns come from (BUG-1 / BUG-2): the sheet read and the header line, each one a choice while the
 * tab still has the file (choosing reads the file again), and the hidden columns left out.
 */
function SourceBlock({ source, busy, onReparse }: { source: Source; busy: boolean; onReparse: (r: Reparse) => void }) {
  const sheetId = useId();
  const rowId = useId();
  const { info, sheetName, headerRow } = source;
  const sheets = info?.sheets ?? [];
  const choices = info?.headerChoices ?? [];
  const sheetLabel = (s: { name: string; hidden: boolean; empty: boolean }) => (s.hidden ? tk('columns.sheetHidden', { name: s.name }) : s.empty ? tk('columns.sheetEmpty', { name: s.name }) : s.name);
  if (!sheetName && headerRow <= 1 && choices.length <= 1 && (info?.hiddenColumns.length ?? 0) === 0) return null;
  return (
    <div className="o-import__source">
      {sheetName &&
        (sheets.length > 1 ? (
          <div className="o-field o-import__option">
            <label className="o-field__label" htmlFor={sheetId}>
              {tk('columns.sheet')}
            </label>
            <div className="o-field__value">
              <select id={sheetId} className="o-import__select" value={sheetName} disabled={busy} onChange={(e) => onReparse({ sheet: e.target.value })}>
                {sheets.map((s) => (
                  <option key={s.name} value={s.name}>
                    {sheetLabel(s)}
                  </option>
                ))}
              </select>
            </div>
          </div>
        ) : (
          <p className="o-import__note">{tk('columns.sheetIs', { name: sheetName })}</p>
        ))}
      {choices.length > 1 ? (
        <div className="o-field o-import__option">
          <label className="o-field__label" htmlFor={rowId}>
            {tk('columns.headerRow')}
          </label>
          <div className="o-field__value">
            <select id={rowId} className="o-import__select" value={headerRow} disabled={busy} onChange={(e) => onReparse({ ...(sheetName ? { sheet: sheetName } : {}), headerRow: Number(e.target.value) })}>
              {choices.map((c) => (
                <option key={c.row} value={c.row}>
                  {tk('columns.headerChoice', { row: c.row, text: c.text })}
                </option>
              ))}
            </select>
          </div>
        </div>
      ) : (
        headerRow > 1 && <p className="o-import__note">{tk('columns.headerRowIs', { row: headerRow })}</p>
      )}
      {(info?.hiddenColumns ?? []).map((h) => (
        <p key={h} className="o-import__note" role="status">
          {lineMessage('hidden_column_ignored', { column: h })}
        </p>
      ))}
    </div>
  );
}

function ColumnsStep({
  meta,
  busy,
  source,
  onReparse,
  headers,
  sample,
  choices,
  onChoose,
  options,
  onOption,
  activeRates,
  missing,
}: {
  meta: TargetMeta;
  busy: boolean;
  source: Source;
  onReparse: (r: Reparse) => void;
  headers: string[];
  sample: Cell[][];
  choices: ColumnChoice;
  onChoose: (column: number, field: string) => void;
  options: Record<string, unknown>;
  onOption: (key: string, v: unknown) => void;
  activeRates: number[];
  missing: string[];
}) {
  const optionFields = (IMPORT_OPTIONS[meta.key] ?? []).filter((o) => o.kind !== 'record' && o.kind !== 'fileName' && (o.kind !== 'vatRate' || meta.fields.some((f) => f.key === 'vatRate')));
  const warning = mappingWarning(meta, headers, choices);
  return (
    <div className="o-import__columns">
      <SourceBlock source={source} busy={busy} onReparse={onReparse} />
      {optionFields.length > 0 && (
        <fieldset className="o-import__options">
          <legend>{tk('options.title')}</legend>
          {optionFields.map((o) => (
            <OptionInput activeRates={activeRates} key={o.key} target={meta.key} field={o} value={options[o.key]} options={options} onChange={(v) => onOption(o.key, v)} />
          ))}
        </fieldset>
      )}
      {missing.length > 0 && (
        <p className="o-import__missing" role="alert">
          {tk('columns.missing', { fields: missing.join(', ') })}
        </p>
      )}
      {warning && (
        <p className="o-import__missing" role="alert" data-testid="import-mapping-warning">
          {warning}
        </p>
      )}
      <div className="o-list__scroll">
        <table className="o-list o-import__table">
          <thead>
            <tr>
              <th scope="col">{tk('columns.fileColumn')}</th>
              <th scope="col">{tk('columns.values')}</th>
              <th scope="col">{tk('columns.field')}</th>
            </tr>
          </thead>
          <tbody>
            {headers.map((h, i) => {
              const values = columnSample(sample, i, { yes: tk('columns.yes'), no: tk('columns.no'), formula: tk('columns.formula') });
              const name = h.trim() || tk('columns.noHeader', { n: i + 1 });
              const why = unimportedReason(meta, h, choices[i] ?? '');
              return (
                <tr key={i} className="o-list__row" data-mapped={choices[i] ? true : undefined}>
                  <th scope="row" className="o-import__header">
                    {name}
                  </th>
                  <td className="o-import__values">{values.length ? values.join(' · ') : <span className="o-import__muted">{tk('columns.empty')}</span>}</td>
                  <td>
                    <select className="o-import__select" aria-label={tk('columns.fieldFor', { column: name })} value={choices[i] ?? ''} onChange={(e) => onChoose(i, e.target.value)}>
                      <option value="">{tk('columns.skip')}</option>
                      {meta.fields.map((f) => (
                        <option key={f.key} value={f.key}>
                          {f.required ? `${fieldLabel(f)} *` : fieldLabel(f)}
                        </option>
                      ))}
                    </select>
                    {why && <span className="o-import__more o-import__muted">{tk(`columns.${why}`)}</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <ul className="o-import__fields" aria-label={tk('columns.fieldsList')}>
        {(() => {
          const mappedFields = new Set(choices.filter((c) => c !== ''));
          return meta.fields.map((f) => {
            const mapped = mappedFields.has(f.key);
            const satisfied = isFieldSatisfied(f, mappedFields);
            return (
              <li key={f.key} className="o-import__field" data-missing={f.required && !satisfied ? true : undefined} data-mapped={mapped || undefined}>
                {fieldLabel(f)}
                {f.required ? ' *' : ''}
                {f.help && <span className="o-import__muted o-import__dash">{i18n.language === 'ar' ? f.helpAr ?? f.help : f.help}</span>}
              </li>
            );
          });
        })()}
      </ul>

    </div>
  );
}

function OptionInput({ target, field, value, options, activeRates, onChange }: { activeRates: number[]; target: string; field: OptionField; value: unknown; options: Record<string, unknown>; onChange: (v: unknown) => void }) {
  const id = useId();
  const labelText = tk(`options.${target}.${field.key}`);
  const [text, setText] = useState(() => (typeof value === 'number' && field.kind === 'money' ? moneyInput(value) : ''));
  const [bad, setBad] = useState(false);
  let input: ReactNode;
  if (field.kind === 'boolean')
    input = <input id={id} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />;
  else if (field.kind === 'text') input = <input id={id} className="o-import__text" maxLength={120} value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value)} />;
  else if (field.kind === 'date') input = <DateInput id={id} value={typeof value === 'string' ? value : null} onChange={(v) => onChange(v ?? '')} invalid={false} required={field.required} />;
  else if (field.kind === 'money')
    input = (
      <input
        id={id}
        className="o-import__text"
        inputMode="decimal"
        value={text}
        aria-invalid={bad || undefined}
        onChange={(e) => {
          // the total is TYPED by the person (a control, never summed here): read as centimes, as every money field
          setText(e.target.value);
          const c = e.target.value.trim() === '' ? null : parseMoney(e.target.value);
          setBad(e.target.value.trim() !== '' && (c === null || c < 1));
          onChange(c ?? '');
        }}
      />
    );
  else if (field.kind === 'vatRate') input = (
    <select id={id} className="o-import__select" disabled={!activeRates.length} value={typeof value === 'number' ? value : ''} onChange={(e) => onChange(Number(e.target.value))}>
      {activeRates.map((bp) => <option key={bp} value={bp}>{tk('options.ratePercent', { rate: bp / 100 })}</option>)}
    </select>
  );
  else if (field.kind === 'goodsType')
    input = (
      <select id={id} className="o-import__select" value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value || undefined)}>
        <option value="">{tk('options.none')}</option>
        {(['stockable', 'consumable'] as const).map((k) => (
          <option key={k} value={k}>
            {tk(`options.goodsTypes.${k}`)}
          </option>
        ))}
      </select>
    );
  else if (field.kind === 'workerKind')
    input = (
      <select id={id} className="o-import__select" value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value || undefined)}>
        <option value="">{tk('options.none')}</option>
        {(['permanent', 'journalier', 'tacheron'] as const).map((k) => (
          <option key={k} value={k}>
            {tk(`options.workerKinds.${k}`)}
          </option>
        ))}
      </select>
    );
  else if (field.kind === 'tenderLot')
    input = <TenderLotSelect id={id} tenderId={typeof options.tenderId === 'string' ? options.tenderId : null} value={typeof value === 'string' ? value : ''} onChange={(v) => onChange(v || null)} />;
  else input = <LocationSelect id={id} site={field.kind === 'site'} value={typeof value === 'string' ? value : ''} onChange={(v) => onChange(v || undefined)} />;
  return (
    <div className="o-field o-import__option">
      <label className="o-field__label" htmlFor={id}>
        {labelText}
        {field.required ? ' *' : ''}
      </label>
      <div className="o-field__value">
        {input}
        {bad && <span className="o-import__problem">{tk('options.badAmount')}</span>}
      </div>
    </div>
  );
}

/** The lots of the tender the import was opened on (tenders.get); none = the lines go to the tender itself. */
function TenderLotSelect({ id, tenderId, value, onChange }: { id: string; tenderId: string | null; value: string; onChange: (v: string) => void }) {
  const q = useOp(tendersGet, { tenderId: tenderId ?? '' }, { enabled: tenderId !== null });
  const lots = q.data?.lots ?? [];
  return (
    <select id={id} className="o-import__select" value={value} disabled={q.isPending && tenderId !== null} onChange={(e) => onChange(e.target.value)}>
      <option value="">{tk('options.noLot')}</option>
      {lots.map((l) => (
        <option key={l.id} value={l.id}>
          {tk('options.lot', { n: l.lotNo, object: l.object })}
        </option>
      ))}
    </select>
  );
}

function LocationSelect({ id, site, value, onChange }: { id: string; site: boolean; value: string; onChange: (v: string) => void }) {
  const q = useOp(locationsList, {});
  const rows = (q.data ?? []).filter((l) => l.active && (site ? l.kind === 'site' : l.kind === 'warehouse' || l.kind === 'vehicle'));
  return (
    <select id={id} className="o-import__select" value={value} disabled={q.isPending} onChange={(e) => onChange(e.target.value)}>
      <option value="">{tk(site ? 'options.chooseSite' : 'options.defaultLocation')}</option>
      {rows.map((l) => (
        <option key={l.id} value={l.id}>
          {l.name}
        </option>
      ))}
    </select>
  );
}

// ---- Test / Import -----------------------------------------------------------------------------------------

function ProgressStep({
  jobId,
  meta,
  phase,
  state,
  running,
  refused,
  tallies,
}: {
  jobId: string;
  meta: TargetMeta;
  phase: Phase;
  state: JobState;
  running: Phase | null;
  refused: boolean;
  tallies: Tallies | null;
}) {
  const done = phase === 'run' && state.status === 'done';
  const pct = progressPercent(state.nextRow, state.rowCount);
  const runCounts = phase === 'run' && (done || state.status === 'importing');
  // empty lines are skipped without a word: never counted as "Prêtes" nor "Refusées" (footers neither, in the import)
  const counts = shownCounts(state.counts, runCounts ? 'run' : 'check', tallies?.check, tallies?.runSkipped ?? 0);
  const keys = runCounts ? ['created', 'updated', 'exists', 'already_imported', 'error'] : ['ok', 'warning', 'error'];
  // BUG-8: at 100 % the test is over, not "en cours"
  const testOver = !running && phase === 'check' && state.status === 'checked';
  const label = running === 'run' || phase === 'run' ? 'progress.import' : testOver ? 'progress.testDone' : 'progress.test';
  return (
    <div className="o-import__progress-step">
      {(running || !done) && (
        <div className="o-import__progress">
          <span className="o-import__progress-label">{tk(label)}</span>
          <div className="o-import__bar-track" role="progressbar" aria-valuemin={0} aria-valuemax={state.rowCount} aria-valuenow={state.nextRow} aria-valuetext={progressText(state.nextRow, state.rowCount)}>
            <div className="o-import__bar-fill" style={{ inlineSize: `${pct}%` }} />
          </div>
          <span className="o-import__progress-count">{progressText(state.nextRow, state.rowCount)}</span>
        </div>
      )}
      {done && (
        <p className="o-import__done" role="status">
          {tk('result.done', { count: countOf(counts, 'created') + countOf(counts, 'updated') })}
        </p>
      )}
      {/* the unpaid customer invoices are in: does the next invoice follow the last one of the earlier software? */}
      {done && meta.key === 'customer_open_items' && <StartNumberAfterImport />}
      {refused && (
        <p className="o-import__problem" role="alert">
          {tk('result.refusedAll')}
        </p>
      )}
      {!meta.partial && phase === 'check' && countOf(counts, 'error') > 0 && !running && (
        <p className="o-import__missing">{tk('result.blockAll')}</p>
      )}
      <dl className="o-import__counts">
        {keys.map((k) => (
          <div key={k} className="o-import__count" data-kind={k}>
            <dt>{tk(`counts.${k}`)}</dt>
            <dd>{formatCount(countOf(counts, k))}</dd>
          </div>
        ))}
      </dl>
      {!running && (state.status === 'checked' || state.status === 'done' || state.status === 'importing' || state.status === 'checking') && <ResultLines jobId={jobId} purged={state.cellsPurged || state.status === 'done'} />}
    </div>
  );
}

const PAGE = 100;

type Note = { code: string; params?: Record<string, string | number | null> | null | undefined };

/** The line's error or first warning, then every other warning, then the info note (computed total, will_update). */
function LineMessages({ code, params, warnings, info }: { code: string | null; params: Note['params']; warnings: readonly Note[]; info: Note | null }) {
  const first = lineMessage(code, params ?? null);
  const more = warnings.map((w) => lineMessage(w.code, w.params ?? null)).filter((m, i, all) => m !== '' && m !== first && all.indexOf(m) === i);
  const note = info ? lineMessage(info.code, info.params ?? null) : '';
  return (
    <>
      {first}
      {more.map((m) => (
        <span key={m} className="o-import__more">
          {m}
        </span>
      ))}
      {note && note !== first && <span className="o-import__more o-import__muted">{note}</span>}
    </>
  );
}

/** The result lines, 100 a page, with "erreurs seulement" (imports.rows: line = the line in the file). */
export function ResultLines({ jobId, purged }: { jobId: string; purged: boolean }) {
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [page, setPage] = useState(1);
  const input = useMemo(() => ({ jobId, onlyErrors, offset: (page - 1) * PAGE, limit: PAGE }), [jobId, onlyErrors, page]);
  const q = useOp(importsRows, input, { keepPrevious: true });
  const filterId = useId();
  return (
    <section className="o-import__lines" aria-label={tk('lines.title')}>
      <div className="o-import__lines-bar">
        <label className="o-import__filter" htmlFor={filterId}>
          <input
            id={filterId}
            type="checkbox"
            checked={onlyErrors}
            onChange={(e) => {
              setOnlyErrors(e.target.checked);
              setPage(1);
            }}
          />
          {tk('lines.onlyErrors')}
        </label>
        {q.data && <Pager page={page} pageSize={PAGE} total={q.data.total} onPage={setPage} />}
      </div>
      {q.isPending ? (
        <Loading rows={3} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.rows.length === 0 ? (
        <p className="o-import__muted">{tk(onlyErrors ? 'lines.noErrors' : 'lines.none')}</p>
      ) : (
        <div className="o-list__scroll">
          <table className="o-list o-import__table">
            <colgroup>
              <col className="o-import__col-line" />
              <col className="o-import__col-status" />
              <col />
              {!purged && <col className="o-import__col-values" />}
            </colgroup>
            <thead>
              <tr>
                <th scope="col">{tk('lines.line')}</th>
                <th scope="col">{tk('lines.status')}</th>
                <th scope="col">{tk('lines.message')}</th>
                {!purged && <th scope="col">{tk('lines.values')}</th>}
              </tr>
            </thead>
            <tbody>
              {q.data.rows.filter((r) => r.code !== 'blank_line').map((r) => (
                <tr key={r.line} className="o-list__row" data-status={r.status ?? undefined}>
                  <td>{r.line}</td>
                  <td>
                    <span className="o-import__status" data-status={r.status ?? undefined}>
                      {r.status ? tk(`status.${r.status}`) : ''}
                    </span>
                  </td>
                  <td className="o-import__reason">
                    <LineMessages code={r.code} params={r.params} warnings={r.warnings} info={r.info} />
                  </td>
                  {!purged && <td className="o-import__muted">{shownCells(r.cells).slice(0, 4).join(' · ')}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

