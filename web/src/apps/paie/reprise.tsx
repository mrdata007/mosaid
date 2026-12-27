// Reprise des cumuls (1177-1179): a company that starts Mosaid payroll after January types, per employee and year,
// what the earlier payroll paid and withheld (the opening year to date), or ticks "no earlier pay this year". Phone
// width first, French and Arabic.
//   /a/paie/reprise?y=2026   the year's people with their state (entered, none, missing before the first run, to check,
//                            locked once a payslip of the year is posted), a short form per person, and a CSV import
//                            (the template has the same columns) for many people at once.
// The server checks every figure and the lock again; a correction is a new version, signed by whoever enters it. Pay
// data never goes to the assistant (assistant/page-context.ts drops /a/paie/*).
import { payrollOpeningYtdList, payrollOpeningYtdNone, payrollOpeningYtdNoneAll, payrollOpeningYtdSet, type OpeningYtdPerson } from '@erp/contract';
import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { FilePicker } from '../../views/form/FilePicker';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { InfoHint } from '../../views/info/InfoHint';
import { invalidatePayroll, useEventFor } from './fill';
import { casablancaToday } from './occasional-logic';
import {
  csvTemplate, emptyOpeningForm, figuresOf, formOfRow, OPENING_FIELDS, openingRefusalOf, openingYearOf, readOpeningCsv, type CsvLine,
  type OpeningForm, type OpeningRefusal,
} from './opening-logic';
import { Chip, useWhen } from './ui';
import { useQueryClient } from '@tanstack/react-query';
import { useToast } from '../../views/states/states';
import './paie.css';
import './occasionnels.css';

/** The first day of this month in Casablanca (YYYY-MM-DD, read in the Africa/Casablanca time zone, whatever its offset), to
 *  compare with leftOn. */
function firstOfThisMonth(): string {
  return `${casablancaToday().slice(0, 7)}-01`;
}

const TONE = { entered: 'success', none: 'info', locked: 'neutral', missing: 'danger', not_needed: 'neutral' } as const;

function Note({ tone, children, alert }: { tone: 'danger' | 'warning' | 'info' | 'success'; children: ReactNode; alert?: boolean }) {
  return (
    <p className="o-pa-note" data-tone={tone} role={alert ? 'alert' : 'status'}>
      {children}
    </p>
  );
}

/** One write of this screen: busy guard, the refusal in words, a reload of the payroll queries on success. */
function useOpeningWrite() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<OpeningRefusal | null>(null);
  async function run(write: () => Promise<unknown>, done: string, onDone: () => void) {
    if (busy) return;
    setBusy(true);
    setRefusal(null);
    try {
      await write();
      await invalidatePayroll(queryClient);
      toast.success(done);
      onDone();
    } catch (e) {
      setRefusal(openingRefusalOf(e));
    } finally {
      setBusy(false);
    }
  }
  return { busy, refusal, run };
}

function PersonForm({ person, year, onClose }: { person: OpeningYtdPerson; year: number; onClose: () => void }) {
  const { t } = useTranslation('paie');
  const id = useId();
  const client = useApiClient();
  const event = useEventFor();
  const write = useOpeningWrite();
  const [form, setForm] = useState<OpeningForm>(() => (person.opening?.kind === 'amounts' ? formOfRow(person.opening) : emptyOpeningForm()));
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const r = figuresOf(form);

  function save() {
    setTried(true);
    if (!r.ok) return;
    const body = { employeeId: person.employeeId, year, figures: r.figures, note: note.trim() || null };
    void write.run(() => client.callOp(payrollOpeningYtdSet, { ...body, clientEventId: event(body) }), t('reprise.saved'), onClose);
  }

  return (
    <form className="o-pa-card" aria-label={t('reprise.formFor', { name: person.displayName })} onSubmit={(e) => { e.preventDefault(); save(); }}>
      <p className="o-pa-help">{t('reprise.formHelp')}</p>
      {OPENING_FIELDS.map((f) => (
        <div key={f} className="o-field o-pa-field">
          <label className="o-field__label" htmlFor={`${id}-${f}`}>
            {t(`reprise.field.${f}`)}
          </label>
          <input
            id={`${id}-${f}`}
            className="o-field__input o-pa-num-input"
            dir="ltr"
            inputMode={f === 'monthsPaid' || f === 'daysDeclared' ? 'numeric' : 'decimal'}
            autoComplete="off"
            aria-invalid={(tried && !r.ok && r.bad.includes(f)) || undefined}
            value={form[f]}
            onChange={(e) => setForm({ ...form, [f]: e.target.value })}
          />
        </div>
      ))}
      <p className="o-pa-help">{t('reprise.familyHelp')}</p>
      <div className="o-field o-pa-field">
        <label className="o-field__label" htmlFor={`${id}-note`}>
          {t('reprise.note')}
        </label>
        <input id={`${id}-note`} className="o-field__input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      {tried && !r.ok && (
        <Note tone="danger" alert>
          {r.problem ? t(`reprise.problem.${r.problem}`) : t('reprise.badFields')}
        </Note>
      )}
      {write.refusal && (
        <Note tone="danger" alert>
          {t(`reprise.errors.${write.refusal}`)}
        </Note>
      )}
      <div className="o-pa-occ-actions">
        <button type="submit" className="o-btn o-btn--primary" disabled={write.busy} aria-busy={write.busy || undefined}>
          {t('reprise.save')}
        </button>
        <button type="button" className="o-btn o-btn--secondary" onClick={onClose}>
          {t('reprise.cancel')}
        </button>
      </div>
    </form>
  );
}

function PersonRow({ person, year, canPrepare }: { person: OpeningYtdPerson; year: number; canPrepare: boolean }) {
  const { t } = useTranslation('paie');
  const when = useWhen();
  const client = useApiClient();
  const event = useEventFor();
  const write = useOpeningWrite();
  const [open, setOpen] = useState(false);
  const o = person.opening;

  function none() {
    const body = { employeeId: person.employeeId, year, note: null };
    void write.run(() => client.callOp(payrollOpeningYtdNone, { ...body, clientEventId: event(body) }), t('reprise.noneSaved'), () => undefined);
  }

  return (
    <li className="o-pa-card">
      <div className="o-pa-row">
        <span className="o-pa-row__label">
          <strong>{person.displayName}</strong> <Chip tone={TONE[person.state]}>{t(`reprise.state.${person.state}`)}</Chip>
        </span>
      </div>
      {o?.kind === 'amounts' && (
        <p className="o-pa-help">
          {t('reprise.summary', { months: o.monthsPaid })} <Money centimes={o.grossCentimes} /> {t('reprise.irShort')} <Money centimes={o.irCentimes} />
        </p>
      )}
      {o && <p className="o-pa-help">{t('reprise.signed', { name: o.enteredByName ?? '—', when: when(o.enteredAt), version: o.version })}</p>}
      {person.locked && <p className="o-pa-help">{t('reprise.lockedHelp')}</p>}
      {canPrepare && !person.locked && !open && (
        <div className="o-pa-occ-actions">
          <button type="button" className="o-btn o-btn--secondary" onClick={() => setOpen(true)}>
            {t(o?.kind === 'amounts' ? 'reprise.correct' : 'reprise.enter')}
          </button>
          {o?.kind !== 'none' && (
            <button type="button" className="o-btn o-btn--secondary" disabled={write.busy} onClick={none}>
              {t('reprise.none')}
            </button>
          )}
        </div>
      )}
      {write.refusal && (
        <Note tone="danger" alert>
          {t(`reprise.errors.${write.refusal}`)}
        </Note>
      )}
      {open && <PersonForm person={person} year={year} onClose={() => setOpen(false)} />}
    </li>
  );
}

/** "No earlier pay before Mosaid" for everyone still missing, in one call (one signed row each). */
function NoneForAll({ missing, year }: { missing: readonly OpeningYtdPerson[]; year: number }) {
  const { t } = useTranslation('paie');
  const client = useApiClient();
  const event = useEventFor();
  const write = useOpeningWrite();
  const [sure, setSure] = useState(false);
  function go() {
    const body = { year, employeeIds: missing.map((p) => p.employeeId), note: null };
    void write.run(() => client.callOp(payrollOpeningYtdNoneAll, { ...body, clientEventId: event(body) }), t('reprise.noneAllSaved', { n: missing.length }),
      () => setSure(false));
  }
  return (
    <div className="o-pa-card">
      <p className="o-pa-help">{t('reprise.noneAllHelp')}</p>
      <label className="o-pa-help">
        <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /> {t('reprise.noneAllConfirm', { year, names: missing.map(p => p.displayName).join(', ') })}
      </label>
      <div className="o-pa-occ-actions">
        <button type="button" className="o-btn o-btn--secondary o-pa-none" disabled={!sure || write.busy} aria-busy={write.busy || undefined} onClick={go}>
          {t('reprise.noneAll')}
        </button>
      </div>
      {write.refusal && (
        <Note tone="danger" alert>
          {t(`reprise.errors.${write.refusal}`)}
        </Note>
      )}
    </div>
  );
}

function CsvImport({ people, year }: { people: readonly OpeningYtdPerson[]; year: number }) {
  const { t } = useTranslation('paie');
  const id = useId();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const [lines, setLines] = useState<CsvLine[] | null>(null);
  const [badHeader, setBadHeader] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pickedName, setPickedName] = useState<string | null>(null);
  const [sent, setSent] = useState<{ ok: number; refused: { line: number; why: OpeningRefusal }[] } | null>(null);

  function template() {
    const url = URL.createObjectURL(new Blob([`﻿${csvTemplate(people)}`], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `reprise-cumuls-${year}.csv`;
    document.body.append(a);
    try {
      a.click();
    } finally {
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    }
  }

  async function pick(file: File | undefined) {
    setSent(null);
    if (!file) return;
    const r = readOpeningCsv(await file.text(), people);
    setBadHeader(!r.header);
    setLines(r.header ? r.lines : null);
  }

  async function send() {
    if (busy || !lines) return;
    setBusy(true);
    const refused: { line: number; why: OpeningRefusal }[] = [];
    let ok = 0;
    for (const l of lines) {
      if (!l.ok) continue;
      try {
        await client.callOp(payrollOpeningYtdSet, { clientEventId: crypto.randomUUID(), employeeId: l.employeeId, year, figures: l.figures, note: t('reprise.csvNote') });
        ok += 1;
      } catch (e) {
        refused.push({ line: l.line, why: openingRefusalOf(e) });
      }
    }
    await invalidatePayroll(queryClient);
    setSent({ ok, refused });
    setLines(null);
    setBusy(false);
  }

  const ready = lines?.filter((l) => l.ok).length ?? 0;
  return (
    <section className="o-pa-card" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className="o-pa-occ-h2">
        {t('reprise.csv')}
      </h2>
      <p className="o-pa-help">
        {t('reprise.csvHelp')}
        <InfoHint label={t('reprise.csv')}>{t('reprise.csvInfo')}</InfoHint>
      </p>
      <div className="o-pa-occ-actions">
        <button type="button" className="o-btn o-btn--secondary" onClick={template}>
          {t('reprise.template')}
        </button>
      </div>
      <div className="o-field o-pa-field">
        <label className="o-field__label" htmlFor={`${id}-file`}>
          {t('reprise.csvPick')}
        </label>
        <div className="o-field__value">
          <FilePicker
            id={`${id}-file`}
            accept=".csv,text/csv"
            disabled={busy}
            fileName={pickedName}
            onChange={(e) => {
              const f = e.target.files?.[0];
              setPickedName(f?.name ?? null);
              e.target.value = '';
              void pick(f);
            }}
          />
        </div>
      </div>
      {badHeader && <Note tone="danger" alert>{t('reprise.csvHeader')}</Note>}
      {lines && (
        <>
          <p className="o-pa-help">{t('reprise.csvReady', { count: ready, total: lines.length })}</p>
          <ul aria-label={t('reprise.csvLines')}>
            {lines.filter((l) => !l.ok).map((l) => (
              <li key={l.line}>
                {t('reprise.csvLine', { line: l.line })} <bdi dir="ltr">{l.ok ? '' : l.who}</bdi> {l.ok ? null : t(`reprise.csvError.${l.error}`)}
              </li>
            ))}
          </ul>
          <div className="o-pa-occ-actions">
            <button type="button" className="o-btn o-btn--primary" disabled={busy || ready === 0} aria-busy={busy || undefined} onClick={() => void send()}>
              {t('reprise.csvSend', { count: ready })}
            </button>
          </div>
        </>
      )}
      {sent && (
        <Note tone={sent.refused.length ? 'warning' : 'success'}>
          {t('reprise.csvDone', { count: sent.ok })}
          {sent.refused.map((r) => ` · ${t('reprise.csvLine', { line: r.line })} ${t(`reprise.errors.${r.why}`)}`).join('')}
        </Note>
      )}
    </section>
  );
}

export function ReprisePage() {
  const { t } = useTranslation('paie');
  const a = useAction();
  const label = useLabel();
  const granted = usePermissions();
  const canPrepare = granted.has('payroll.prepare');
  const [params, setParams] = useSearchParams();
  const year = openingYearOf(params.get('y'));
  const q = useOp(payrollOpeningYtdList, { year });

  let body: ReactNode;
  if (q.isPending) body = <Loading rows={3} />;
  else if (q.isError) body = <ErrorState error={q.error} message={t(`reprise.errors.${openingRefusalOf(q.error)}`)} onRetry={() => void q.refetch()} />;
  else if (q.data.length === 0) body = <Empty title={t('reprise.empty')} help={t('reprise.emptyHelp')} />;
  else {
    const missing = q.data.filter((p) => p.state === 'missing');
    // Fable S2-2: the bulk "Aucune paie avant Mosaid" is for people still employed this month; someone who left
    // earlier was paid by the old payroll and stays in the red note with his own "Saisir les cumuls" button.
    const stillEmployed = missing.filter((p) => !p.leftOn || p.leftOn >= firstOfThisMonth());
    body = (
      <>
        {missing.length > 0 ? (
          <Note tone="danger">{missing.length === 1 ? t('singleMissing', { name: missing[0]!.displayName }) : t('reprise.missing', { n: missing.length, names: missing.map((p) => p.displayName).join(', ') })}</Note>
        ) : (
          <Note tone="success">{t('reprise.noneMissing')}</Note>
        )}
        {canPrepare && stillEmployed.length > 0 && <NoneForAll missing={stillEmployed} year={year} />}
        {canPrepare && <CsvImport people={q.data} year={year} />}
        <ul className="o-pa-list" aria-label={t('reprise.people')}>
          {q.data.map((p) => (
            <PersonRow key={p.employeeId} person={p} year={year} canPrepare={canPrepare} />
          ))}
        </ul>
      </>
    );
  }

  return (
    <div className="o-list-view o-pa o-pa-occ" data-bureau="payroll">
      <ControlPanel start={<Breadcrumbs crumbs={[{ label: label(a.action.titleKey) }]} />} />
      <div className="o-content">
        <p className="o-pa-help o-pa-intro">
          {t('reprise.intro')}
          <InfoHint label={label(a.action.titleKey)}>{t('reprise.introInfo')}</InfoHint>
        </p>
        <nav className="o-pa-occ-years" aria-label={t('reprise.year')}>
          <button type="button" className="o-btn o-btn--secondary" aria-label={t('reprise.yearPrev')} disabled={year <= 2000} onClick={() => setParams({ y: String(year - 1) })}>
            <span aria-hidden="true">{t('occ.prevSign')}</span>
          </button>
          <span className="o-pa-occ-years__now" aria-current="date">
            {year}
          </span>
          <button type="button" className="o-btn o-btn--secondary" aria-label={t('reprise.yearNext')} disabled={year >= 2100} onClick={() => setParams({ y: String(year + 1) })}>
            <span aria-hidden="true">{t('occ.nextSign')}</span>
          </button>
        </nav>
        {body}
      </div>
    </div>
  );
}
