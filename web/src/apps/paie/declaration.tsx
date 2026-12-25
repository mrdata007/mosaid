// Payroll C11 Déclaration annuelle des salaires (DGI état 9421, Simpl-IR EDI v5.1), in Paie. Phone width first, French
// and Arabic.
//   /a/paie/declaration?y=2026   the year: what is missing (named, blocks the file), the warnings, the totals of the
//                                 posted payroll, the declarant (commune, fax, legal representative: the gérant or the
//                                 owner of a sole proprietorship), each person's declaration identity, the IR payments
//                                 typed from the Simpl-IR receipts, and the file (TraitementEtSalaire_<IF>_<year>.xml,
//                                 a zip on request) to upload on Simpl-IR.
// Mosaid never sends anything to the DGI. No official XSD exists; the format follows a file Simpl-IR accepted, still
// "à vérifier sur SIMPL-IR avant le premier dépôt". Every figure is the server's. Pay data never goes to the assistant (assistant/page-context.ts drops /a/paie/*);
// the file is streamed, never stored.
import {
  DTS_FILE_PATH,
  payrollDtsCommunes,
  payrollDtsDeclarant,
  payrollDtsDeclarantSet,
  payrollDtsIdentities,
  payrollDtsIdentitySet,
  payrollDtsYear,
  payrollIrRemittanceAdd,
  payrollIrRemittanceCancel,
  payrollIrRemittances,
  type OpOutput,
} from '@erp/contract';
import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { ApiFailure, failureFromAnswer } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { apiBase } from '../../api/transport';
import { Money } from '../../i18n/Money';
import { DateInput } from '../../views/form/DateInput';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { Dialog } from '../../views/dialog/Dialog';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { InfoHint } from '../../views/info/InfoHint';
import { dtsFileNameOf, dtsRefusalOf, filterCommunes, identityGaps, issueKey, remittanceBody, type DtsRefusal, type RemittanceDraft, type RemittanceProblem } from './dts-logic';
import { useEventFor, useWrite } from './fill';
import { casablancaToday, yearOf } from './occasional-logic';
import { AmountRow, Chip, useMonthName } from './ui';
import { normalizeDigits } from '../../views/form/parse';
import './paie.css';
import './occasionnels.css';
import './declaration.css';

type Year = OpOutput<typeof payrollDtsYear>;
type Identity = OpOutput<typeof payrollDtsIdentities>[number];
type Declarant = OpOutput<typeof payrollDtsDeclarant>;
type Issue = Year['missing'][number];

function DtsRefusalLine({ code }: { code: DtsRefusal | null }) {
  const { t } = useTranslation('paie');
  if (!code) return null;
  return (
    <p className="o-pa-note" data-tone="danger" role="alert">
      {t(`dts.errors.${code}`)}
    </p>
  );
}

/** The write helper of Paie, its refusal said with this screen's words. */
function useDtsWrite() {
  const w = useWrite();
  const [code, setCode] = useState<DtsRefusal | null>(null);
  async function run(write: () => Promise<unknown>, done: string | null, onDone: () => void) {
    setCode(null);
    await w.run(async () => {
      try {
        return await write();
      } catch (e) {
        setCode(dtsRefusalOf(e));
        throw e;
      }
    }, done, onDone);
  }
  return { busy: w.busy, refusal: code, run, clear: () => setCode(null) };
}

/** `help` stays written (an instruction, a limit); `info`, a pure explanation, opens from the "i" (2026-12-17). */
function Field({ id, label, help, info, bad, children }: { id: string; label: string; help?: string; info?: string; bad?: boolean; children: ReactNode }) {
  const name = (
    <label className="o-field__label" htmlFor={id}>
      {label}
    </label>
  );
  return (
    <div className="o-field o-pa-field" data-bad={bad || undefined}>
      {info ? (
        <div className="o-field__head">
          {name}
          <InfoHint label={label}>{info}</InfoHint>
        </div>
      ) : (
        name
      )}
      <div className="o-field__value">{children}</div>
      {help && <p className="o-pa-help">{help}</p>}
    </div>
  );
}

function Card({ id, title, help, children }: { id: string; title: string; help?: string; children: ReactNode }) {
  return (
    <section className="o-pa-card o-pa-dts-card" aria-labelledby={id}>
      <h2 id={id} className="o-pa-occ-h2">
        {title}
      </h2>
      {help && <p className="o-pa-help">{help}</p>}
      {children}
    </section>
  );
}

// ---- the file ------------------------------------------------------------------------------------------------------

/** Downloads the year's file (POST, the server streams it; nothing is stored). */
async function downloadFile(year: number, format: 'zip' | 'xml'): Promise<void> {
  const res = await fetch(`${apiBase()}${DTS_FILE_PATH}`, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'X-Mosaid-Web': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ year, format }),
  });
  if (!res.ok) throw failureFromAnswer(res.status, await res.json().catch(() => null));
  const name = dtsFileNameOf(res.headers.get('Content-Disposition'));
  if (!name) throw new ApiFailure(res.status, 'bad_answer');
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}

function FileButtons({ year, ready }: { year: number; ready: boolean }) {
  const { t } = useTranslation('paie');
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState<DtsRefusal | null>(null);
  async function go(format: 'zip' | 'xml') {
    if (busy) return;
    setBusy(true);
    setCode(null);
    try {
      await downloadFile(year, format);
    } catch (e) {
      setCode(dtsRefusalOf(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="o-pa-dts-file">
      <p className="o-pa-note" data-tone="warning">
        {t('dts.verify')}
        <InfoHint label={t('dts.verifyLabel')}>{t('dts.verifyInfo')}</InfoHint>
      </p>
      <div className="o-pa-occ-actions">
        <button type="button" className="o-btn o-btn--primary" disabled={!ready || busy} aria-busy={busy || undefined} onClick={() => void go('xml')}>
          {busy ? t('dts.downloading') : t('dts.download')}
        </button>
        <button type="button" className="o-btn o-btn--secondary" disabled={!ready || busy} onClick={() => void go('zip')}>
          {t('dts.downloadZip')}
        </button>
      </div>
      {!ready && <p className="o-pa-help">{t('dts.notReady')}</p>}
      <p className="o-pa-help">{t('dts.uploadHelp')}</p>
      <DtsRefusalLine code={code} />
    </div>
  );
}

// ---- what is missing, the warnings, the totals ---------------------------------------------------------------------

function IssueList({ year, kind, issues }: { year: number; kind: 'missing' | 'warning'; issues: Issue[] }) {
  const { t } = useTranslation('paie');
  const monthName = useMonthName();
  return (
    <ul className="o-pa-dts-issues" data-kind={kind}>
      {issues.map((i, n) => (
        <li key={`${i.code}-${i.id ?? ''}-${n}`} className="o-pa-dts-issue">
          <Chip tone={kind === 'missing' ? 'danger' : 'warning'}>
            {t(i.subject === 'employee' ? 'dts.subject.employee' : i.subject === 'company' ? 'dts.subject.company' : 'dts.subject.payroll')}
          </Chip>
          <span className="o-pa-dts-issue__text">
            {i.name && (
              <strong className="o-pa-dts-issue__who" dir="auto">
                {i.name}
              </strong>
            )}
            <span>{t(issueKey(kind, i.code) as 'dts.missing.other')}</span>
            {i.months && i.months.length > 0 && (
              <span className="o-pa-help">{t('dts.months', { months: i.months.map((m) => monthName(year, m)).join(', ') })}</span>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

function YearState({ year }: { year: number }) {
  const { t } = useTranslation('paie');
  const q = useOp(payrollDtsYear, { year });
  if (q.isPending) return <Loading rows={3} />;
  if (q.isError) return <ErrorState error={q.error} message={t(`dts.errors.${dtsRefusalOf(q.error)}`)} onRetry={() => void q.refetch()} />;
  const y = q.data;
  const ready = y.missing.length === 0;
  const pp = y.totals.permanent;
  return (
    <>
      <Card id="dts-state" title={t('dts.state')}>
        <p className="o-pa-card__title">{y.check.payslips ? t('slipCount', { n: y.check.payslips }) : t('noSlips')}</p>
        {!y.check.payslips && <p className="o-pa-note" data-tone="warning">{t('emptyFile')}</p>}
        {ready ? (y.check.payslips > 0 && (
          <p className="o-pa-note" data-tone={y.warnings.length ? 'warning' : 'success'} role="status">
            {y.warnings.length ? t('reviewFile') : t('dts.ready')}
          </p>
        )) : (
          <>
            <p className="o-pa-note" data-tone="danger" role="status">
              {t('dts.missingTitle', { count: y.missing.length })}
            </p>
            <IssueList year={year} kind="missing" issues={y.missing} />
          </>
        )}
        {y.warnings.length > 0 && (
          <>
            <h3 className="o-pa-card__title">{t('dts.warningsTitle')}</h3>
            <IssueList year={year} kind="warning" issues={y.warnings} />
          </>
        )}
        <FileButtons year={year} ready={ready} />
      </Card>
      <Card id="dts-totals" title={t('dts.totals')} help={t('dts.totalsHelp', { count: y.check.payslips })}>
        <dl className="o-pa-occ-facts">
          <dt>{t('dts.headcount.permanent')}</dt>
          <dd>{y.headcount.permanent}</dd>
          <dt>{t('dts.headcount.occasional')}</dt>
          <dd>{y.headcount.occasional}</dd>
        </dl>
        <AmountRow label={t('dts.amount.gross')} centimes={pp.grossCentimes} />
        <AmountRow label={t('dts.amount.grossTaxable')} centimes={pp.grossTaxableCentimes} />
        <AmountRow label={t('dts.amount.deductions')} centimes={pp.totalDeductionsCentimes} />
        <AmountRow label={t('dts.amount.netTaxable')} centimes={pp.netTaxableCentimes} />
        <AmountRow label={t('dts.amount.ir')} centimes={pp.irCentimes} strong />
        {y.headcount.occasional > 0 && (
          <>
            <AmountRow label={t('dts.amount.occasionalGross')} centimes={y.totals.occasional.grossCentimes} />
            <AmountRow label={t('dts.amount.occasionalIr')} centimes={y.totals.occasional.irCentimes} strong />
          </>
        )}
      </Card>
    </>
  );
}

// ---- the declarant -------------------------------------------------------------------------------------------------

function CommunePicker({ id, value, label, onPick }: { id: string; value: string | null; label: string | null; onPick: (code: string, label: string) => void }) {
  const { t } = useTranslation('paie');
  const [query, setQuery] = useState('');
  const list = useOp(payrollDtsCommunes, {}, { enabled: query.trim() !== '' });
  const found = list.data ? filterCommunes(list.data, query) : [];
  return (
    <div className="o-pa-dts-commune">
      <p className="o-pa-dts-commune__now">
        {value ? (
          <>
            <span dir="ltr">{value}</span> <span>{label}</span>
          </>
        ) : (
          t('dts.declarant.noCommune')
        )}
      </p>
      <input
        id={id}
        className="o-field__input"
        type="search"
        autoComplete="off"
        placeholder={t('dts.declarant.communeSearch')}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {list.isError && <DtsRefusalLine code={dtsRefusalOf(list.error)} />}
      {query.trim() !== '' && list.data && found.length === 0 && <p className="o-pa-help">{t('dts.declarant.communeNone')}</p>}
      {found.length > 0 && (
        <ul className="o-pa-dts-commune__list" aria-label={t('dts.declarant.communeResults')}>
          {found.map((c) => (
            <li key={c.code}>
              <button type="button" className="o-pa-dts-commune__option" aria-pressed={c.code === value} onClick={() => (onPick(c.code, c.label), setQuery(''))}>
                <span dir="ltr">{c.code}</span>
                <span>{c.label}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function DeclarantForm({ d }: { d: Declarant }) {
  const { t } = useTranslation('paie');
  const id = useId();
  const client = useApiClient();
  const eventFor = useEventFor();
  const write = useDtsWrite();
  const canEdit = usePermissions().has('payroll.declare');
  const [commune, setCommune] = useState<{ code: string | null; label: string | null }>({ code: d.communeCode, label: d.communeLabel });
  const [fax, setFax] = useState(d.fax ?? '');
  const [last, setLast] = useState(d.ownerLastName ?? '');
  const [first, setFirst] = useState(d.ownerFirstName ?? '');
  const [docType, setDocType] = useState<'' | 'cin' | 'carte_sejour'>(d.ownerIdDocType ?? '');
  const [docNumber, setDocNumber] = useState(d.ownerIdNumber ?? '');
  const L = d.legal;

  function save() {
    const body = {
      communeCode: commune.code, fax: normalizeDigits(fax).trim() || null,
      // The legal representative, for every company (header nom, prenom, numeroCIN of the file).
      ownerLastName: last.trim() || null, ownerFirstName: first.trim() || null,
      ownerIdDocType: docType ? docType : null, ownerIdNumber: docType ? docNumber.trim() || null : null,
    };
    void write.run(() => client.callOp(payrollDtsDeclarantSet, { ...body, clientEventId: eventFor(body) }), t('dts.saved'), () => undefined);
  }

  return (
    <>
      <dl className="o-pa-occ-facts">
        <dt>{t('dts.declarant.legalName')}</dt>
        <dd dir="auto">{L.legalName ?? t('dts.none')}</dd>
        <dt>{t('dts.declarant.taxId')}</dt>
        <dd dir="ltr">{L.taxId ?? t('dts.none')}</dd>
        <dt>{t('dts.declarant.address')}</dt>
        <dd dir="auto">{[L.address, L.city].filter(Boolean).join(', ') || t('dts.none')}</dd>
        <dt>{t('dts.declarant.cnss')}</dt>
        <dd dir="ltr">{L.cnssNumber ?? t('dts.none')}</dd>
      </dl>
      <p className="o-pa-help o-pa-dts-inline">
        <span>{t('dts.declarant.legalHelp')}</span>
        <Link to="/a/parametres/societes">{t('dts.declarant.legalLink')}</Link>
      </p>
      {canEdit ? (
        <div className="o-pa-form">
          <Field id={`${id}-commune`} label={t('dts.declarant.commune')} help={t('dts.declarant.communeHelp')} info={t('dts.declarant.communeInfo')}>
            <CommunePicker id={`${id}-commune`} value={commune.code} label={commune.label} onPick={(code, label) => setCommune({ code, label })} />
          </Field>
          <Field id={`${id}-fax`} label={t('dts.declarant.fax')}>
            <input id={`${id}-fax`} className="o-field__input" dir="ltr" inputMode="tel" autoComplete="off" value={fax} onChange={(e) => setFax(e.target.value)} />
          </Field>
          <fieldset className="o-pa-fieldset">
            <legend className="o-pa-fieldset__title">{t('dts.declarant.owner')}</legend>
            <InfoHint label={t('dts.declarant.owner')}>{t('dts.declarant.ownerHelp')}</InfoHint>
            <Field id={`${id}-last`} label={t('dts.identity.lastName')}>
              <input id={`${id}-last`} className="o-field__input" autoComplete="off" value={last} onChange={(e) => setLast(e.target.value)} />
            </Field>
            <Field id={`${id}-first`} label={t('dts.identity.firstName')}>
              <input id={`${id}-first`} className="o-field__input" autoComplete="off" value={first} onChange={(e) => setFirst(e.target.value)} />
            </Field>
            <Field id={`${id}-doc`} label={t('dts.identity.docType')}>
              <select id={`${id}-doc`} className="o-field__input" value={docType} onChange={(e) => setDocType(e.target.value as '' | 'cin' | 'carte_sejour')}>
                <option value="">{t('dts.identity.docChoose')}</option>
                <option value="cin">{t('dts.identity.doc.cin')}</option>
                <option value="carte_sejour">{t('dts.identity.doc.carte_sejour')}</option>
              </select>
            </Field>
            <Field id={`${id}-docnum`} label={t('dts.declarant.ownerDocNumber')}>
              <input id={`${id}-docnum`} className="o-field__input" dir="ltr" autoComplete="off" value={docNumber} onChange={(e) => setDocNumber(e.target.value)} />
            </Field>
          </fieldset>
          <div className="o-pa-occ-actions">
            <button type="button" className="o-btn o-btn--primary" disabled={write.busy} onClick={save}>
              {t('dts.save')}
            </button>
          </div>
          <DtsRefusalLine code={write.refusal} />
        </div>
      ) : (
        <p className="o-pa-help">{commune.code ? `${commune.code} ${commune.label ?? ''}` : t('dts.declarant.noCommune')}</p>
      )}
    </>
  );
}

function DeclarantCard() {
  const { t } = useTranslation('paie');
  const q = useOp(payrollDtsDeclarant, {});
  let body: ReactNode;
  if (q.isPending) body = <Loading rows={2} />;
  else if (q.isError) body = <ErrorState error={q.error} message={t(`dts.errors.${dtsRefusalOf(q.error)}`)} onRetry={() => void q.refetch()} />;
  else body = <DeclarantForm key={q.data.updatedAt ?? 'new'} d={q.data} />;
  return (
    <Card id="dts-declarant" title={t('dts.declarant.title')}>
      {body}
    </Card>
  );
}

// ---- the people ----------------------------------------------------------------------------------------------------

function IdentityDialog({ row, onClose }: { row: Identity; onClose: () => void }) {
  const { t } = useTranslation('paie');
  const id = useId();
  const client = useApiClient();
  const eventFor = useEventFor();
  const write = useDtsWrite();
  const [last, setLast] = useState(row.lastName ?? '');
  const [first, setFirst] = useState(row.firstName ?? '');
  const [docType, setDocType] = useState<'' | 'cin' | 'carte_sejour'>(row.idDocType ?? '');
  const [taxId, setTaxId] = useState(row.taxId ?? '');
  const [ppr, setPpr] = useState(row.pprNumber ?? '');
  const [number, setNumber] = useState(row.employeeNumber ?? '');
  const [tried, setTried] = useState(false);
  const bad = { last: last.trim() === '', first: first.trim() === '', doc: docType === '', number: !/^([0-9]{1,20})?$/.test(normalizeDigits(number).trim()) };

  function save() {
    setTried(true);
    if (bad.last || bad.first || bad.number || docType === '') return;
    const body = { employeeId: row.employeeId, lastName: last.trim(), firstName: first.trim(), idDocType: docType, taxId: normalizeDigits(taxId).trim() || null,
      pprNumber: normalizeDigits(ppr).trim() || null, employeeNumber: normalizeDigits(number).trim() || null };
    void write.run(() => client.callOp(payrollDtsIdentitySet, { ...body, clientEventId: eventFor(body) }), t('dts.saved'), onClose);
  }

  return (
    <Dialog
      title={row.displayName}
      onClose={onClose}
      buttons={[
        { label: t('dts.close'), onClick: onClose },
        { label: t('dts.save'), onClick: save, primary: true, disabled: write.busy },
      ]}
    >
      <div className="o-pa-occ-form">
        <p className="o-pa-help">
          {t('dts.identity.help')}
          <InfoHint label={t('dts.identity.docType')}>{t('dts.identity.helpInfo')}</InfoHint>
        </p>
        <Field id={`${id}-last`} label={t('dts.identity.lastName')} bad={tried && bad.last}>
          <input id={`${id}-last`} className="o-field__input" autoComplete="off" aria-invalid={(tried && bad.last) || undefined} value={last} onChange={(e) => setLast(e.target.value)} />
        </Field>
        <Field id={`${id}-first`} label={t('dts.identity.firstName')} bad={tried && bad.first}>
          <input id={`${id}-first`} className="o-field__input" autoComplete="off" aria-invalid={(tried && bad.first) || undefined} value={first} onChange={(e) => setFirst(e.target.value)} />
        </Field>
        <Field id={`${id}-doc`} label={t('dts.identity.docType')} bad={tried && bad.doc}>
          <select id={`${id}-doc`} className="o-field__input" aria-invalid={(tried && bad.doc) || undefined} value={docType} onChange={(e) => setDocType(e.target.value as '' | 'cin' | 'carte_sejour')}>
            <option value="">{t('dts.identity.docChoose')}</option>
            <option value="cin">{t('dts.identity.doc.cin')}</option>
            <option value="carte_sejour">{t('dts.identity.doc.carte_sejour')}</option>
          </select>
        </Field>
        <p className="o-pa-help">
          {row.idNumber ? t('dts.identity.idNumber', { number: row.idNumber }) : t('dts.identity.idNumberMissing')}
        </p>
        <Field id={`${id}-if`} label={t('dts.identity.taxId')} help={t('dts.identity.taxIdHelp')} info={t('dts.identity.taxIdInfo')}>
          <input id={`${id}-if`} className="o-field__input" dir="ltr" inputMode="numeric" autoComplete="off" value={taxId} onChange={(e) => setTaxId(e.target.value)} />
        </Field>
        <Field id={`${id}-ppr`} label={t('dts.identity.ppr')} help={t('dts.identity.pprHelp')}>
          <input id={`${id}-ppr`} className="o-field__input" dir="ltr" autoComplete="off" value={ppr} onChange={(e) => setPpr(e.target.value)} />
        </Field>
        <Field id={`${id}-number`} label={t('dts.identity.employeeNumber')} help={t('dts.identity.employeeNumberHelp')} bad={tried && bad.number}>
          <input id={`${id}-number`} className="o-field__input" dir="ltr" inputMode="numeric" autoComplete="off" aria-invalid={(tried && bad.number) || undefined} value={number} onChange={(e) => setNumber(e.target.value)} />
        </Field>
        <DtsRefusalLine code={write.refusal} />
      </div>
    </Dialog>
  );
}

function PeopleCard() {
  const { t } = useTranslation('paie');
  const granted = usePermissions();
  const q = useOp(payrollDtsIdentities, {});
  const [editing, setEditing] = useState<Identity | null>(null);
  const canEdit = granted.has('payroll.prepare');
  let body: ReactNode;
  if (q.isPending) body = <Loading rows={3} />;
  else if (q.isError) body = <ErrorState error={q.error} message={t(`dts.errors.${dtsRefusalOf(q.error)}`)} onRetry={() => void q.refetch()} />;
  else if (q.data.length === 0) body = <Empty title={t('dts.people.empty')} help={t('dts.people.emptyHelp')} />;
  else
    body = (
      <ul className="o-pa-dts-people" aria-label={t('dts.people.title')}>
        {q.data.map((r) => {
          const gaps = identityGaps(r);
          return (
            <li key={r.employeeId} className="o-pa-dts-person">
              <span className="o-pa-dts-person__name" dir="auto">
                {r.lastName && r.firstName ? `${r.lastName} ${r.firstName}` : r.displayName}
              </span>
              <span className="o-pa-dts-person__state">
                {gaps.length === 0 ? (
                  <Chip tone="success">{t('dts.people.complete')}</Chip>
                ) : (
                  gaps.map((g) => (
                    <Chip key={g} tone="danger">
                      {t(`dts.people.gap.${g}`)}
                    </Chip>
                  ))
                )}
              </span>
              <span className="o-pa-dts-person__actions">
                {canEdit && (
                  <button type="button" className="o-btn o-btn--secondary" onClick={() => setEditing(r)}>
                    {t(gaps.length === 0 ? 'dts.people.edit' : 'dts.people.complete_action')}
                  </button>
                )}
                {gaps.includes('id_number') && granted.has('employees.view') && (
                  <Link className="o-btn o-btn--secondary" to={`/a/employes/employes/${r.employeeId}`}>
                    {t('dts.people.employeeFile')}
                  </Link>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    );
  return (
    <Card id="dts-people" title={t('dts.people.title')} help={t('dts.people.help')}>
      {body}
      {editing && <IdentityDialog row={editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

// ---- the IR payments -----------------------------------------------------------------------------------------------

const MEANS = ['SIR', 'ES', 'CH'] as const;

function RemittanceDialog({ year, onClose }: { year: number; onClose: () => void }) {
  const { t } = useTranslation('paie');
  const id = useId();
  const client = useApiClient();
  const eventFor = useEventFor();
  const write = useDtsWrite();
  const monthName = useMonthName();
  const [d, setD] = useState<RemittanceDraft>({ month: '', paidOn: casablancaToday(), principal: '', penalty: '', majoration: '', means: 'SIR',
    reference: '', receipt: '' });
  const [problem, setProblem] = useState<RemittanceProblem | null>(null);
  const set = (patch: Partial<RemittanceDraft>) => (setD((x) => ({ ...x, ...patch })), setProblem(null));

  function save() {
    const body = remittanceBody(year, d);
    if (typeof body === 'string') return setProblem(body);
    void write.run(() => client.callOp(payrollIrRemittanceAdd, { ...body, clientEventId: eventFor(body) }), t('dts.saved'), onClose);
  }

  return (
    <Dialog
      title={t('dts.payments.add')}
      onClose={onClose}
      buttons={[
        { label: t('dts.close'), onClick: onClose },
        { label: t('dts.save'), onClick: save, primary: true, disabled: write.busy },
      ]}
    >
      <div className="o-pa-occ-form">
        <p className="o-pa-help">{t('dts.payments.addHelp')}</p>
        <Field id={`${id}-month`} label={t('dts.payments.month')} bad={problem === 'month'}>
          <select id={`${id}-month`} className="o-field__input" aria-invalid={problem === 'month' || undefined} value={d.month} onChange={(e) => set({ month: e.target.value })}>
            <option value="">{t('dts.payments.monthChoose')}</option>
            {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
              <option key={m} value={String(m)}>
                {monthName(year, m)}
              </option>
            ))}
          </select>
        </Field>
        <Field id={`${id}-date`} label={t('dts.payments.paidOn')} bad={problem === 'date'} help={problem === 'date' ? t('dts.payments.dateBad') : undefined}>
          <DateInput id={`${id}-date`} invalid={problem === 'date'} value={d.paidOn || null} onChange={(v) => set({ paidOn: v ?? '' })} formatHint />
        </Field>
        <Field id={`${id}-principal`} label={t('dts.payments.principal')} bad={problem === 'principal' || problem === 'total'}>
          <input id={`${id}-principal`} className="o-field__input o-pa-num-input" dir="ltr" inputMode="decimal" autoComplete="off" aria-invalid={problem === 'principal' || undefined} value={d.principal} onChange={(e) => set({ principal: e.target.value })} />
        </Field>
        <Field id={`${id}-penalty`} label={t('dts.payments.penalty')} bad={problem === 'penalty'}>
          <input id={`${id}-penalty`} className="o-field__input o-pa-num-input" dir="ltr" inputMode="decimal" autoComplete="off" value={d.penalty} onChange={(e) => set({ penalty: e.target.value })} />
        </Field>
        <Field id={`${id}-majoration`} label={t('dts.payments.majoration')} bad={problem === 'majoration'} help={t('dts.payments.lateHelp')}>
          <input id={`${id}-majoration`} className="o-field__input o-pa-num-input" dir="ltr" inputMode="decimal" autoComplete="off" value={d.majoration} onChange={(e) => set({ majoration: e.target.value })} />
        </Field>
        <Field id={`${id}-means`} label={t('dts.payments.means')} info={t('dts.payments.meansHelp')}>
          <select id={`${id}-means`} className="o-field__input" value={d.means} onChange={(e) => set({ means: e.target.value as RemittanceDraft['means'] })}>
            {MEANS.map((m) => (
              <option key={m} value={m}>
                {t(`dts.payments.meansOf.${m}`)}
              </option>
            ))}
          </select>
        </Field>
        <Field id={`${id}-ref`} label={t('dts.payments.reference')}>
          <input id={`${id}-ref`} className="o-field__input" dir="ltr" autoComplete="off" maxLength={60} value={d.reference} onChange={(e) => set({ reference: e.target.value })} />
        </Field>
        <Field id={`${id}-receipt`} label={t('dts.payments.receipt')}>
          <input id={`${id}-receipt`} className="o-field__input" dir="ltr" autoComplete="off" maxLength={60} value={d.receipt} onChange={(e) => set({ receipt: e.target.value })} />
        </Field>
        {problem && (
          <p className="o-pa-note" data-tone="danger" role="alert">
            {t(`dts.payments.problem.${problem}`)}
          </p>
        )}
        <DtsRefusalLine code={write.refusal} />
      </div>
    </Dialog>
  );
}

function PaymentsCard({ year }: { year: number }) {
  const { t, i18n } = useTranslation('paie');
  const granted = usePermissions();
  const client = useApiClient();
  const eventFor = useEventFor();
  const write = useDtsWrite();
  const monthName = useMonthName();
  const q = useOp(payrollIrRemittances, { year });
  const [adding, setAdding] = useState(false);
  const canEdit = granted.has('payroll.declare');
  const day = (iso: string) => new Intl.DateTimeFormat(i18n.language === 'ar' ? 'ar-MA' : 'fr-MA', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  let body: ReactNode;
  if (q.isPending) body = <Loading rows={3} />;
  else if (q.isError) body = <ErrorState error={q.error} message={t(`dts.errors.${dtsRefusalOf(q.error)}`)} onRetry={() => void q.refetch()} />;
  else {
    const months = q.data.months.filter((m) => m.withheldCentimes !== 0 || q.data.rows.some((r) => r.month === m.month));
    body =
      months.length === 0 ? (
        <p className="o-pa-help">{t('dts.payments.empty')}</p>
      ) : (
        <ul className="o-pa-dts-months">
          {months.map((m) => {
            const rows = q.data.rows.filter((r) => r.month === m.month);
            const tone = m.paidPrincipalCentimes === m.withheldCentimes ? 'success' : rows.some((r) => r.status === 'valide') ? 'warning' : 'danger';
            return (
              <li key={m.month} className="o-pa-dts-month">
                <span className="o-pa-run__head">
                  <span className="o-pa-run__month">{monthName(year, m.month)}</span>
                  <Chip tone={tone}>{t(`dts.payments.state.${tone}`)}</Chip>
                </span>
                <AmountRow label={t('dts.payments.withheld')} centimes={m.withheldCentimes} />
                <AmountRow label={t('dts.payments.paid')} centimes={m.paidPrincipalCentimes} />
                {rows.map((r) => (
                  <div key={r.id} className="o-pa-dts-payment" data-status={r.status}>
                    <span className="o-pa-dts-inline">
                      <span>{t('dts.payments.line', { date: day(r.paidOn), means: t(`dts.payments.meansOf.${r.means}`) })}</span>
                      {r.reference && <span dir="ltr">{r.reference}</span>}
                    </span>
                    <Money centimes={r.totalCentimes} wrapCurrency />
                    {r.status === 'annule' ? (
                      <Chip tone="neutral">{t('dts.payments.cancelled')}</Chip>
                    ) : (
                      canEdit && (
                        <button
                          type="button"
                          className="o-btn o-btn--secondary"
                          disabled={write.busy}
                          onClick={() => {
                            const b = { remittanceId: r.id };
                            void write.run(() => client.callOp(payrollIrRemittanceCancel, { ...b, clientEventId: eventFor(b) }), t('dts.payments.cancelDone'), () => undefined);
                          }}
                        >
                          {t('dts.payments.cancel')}
                        </button>
                      )
                    )}
                  </div>
                ))}
              </li>
            );
          })}
        </ul>
      );
  }
  return (
    <Card id="dts-payments" title={t('dts.payments.title')} help={t('dts.payments.help')}>
      {body}
      <DtsRefusalLine code={write.refusal} />
      {canEdit && (
        <div className="o-pa-occ-actions">
          <button type="button" className="o-btn o-btn--secondary" onClick={() => setAdding(true)}>
            {t('dts.payments.add')}
          </button>
        </div>
      )}
      {adding && <RemittanceDialog year={year} onClose={() => setAdding(false)} />}
    </Card>
  );
}

// ---- the page ------------------------------------------------------------------------------------------------------

export function DeclarationPage() {
  const { t } = useTranslation('paie');
  const a = useAction();
  const label = useLabel();
  const [params, setParams] = useSearchParams();
  // The declaration filed in the first months of a year is the one of the year before.
  const year = params.get('y') ? yearOf(params.get('y')) : yearOf(null) - (Number(casablancaToday().slice(5, 7)) <= 3 ? 1 : 0);
  const setYear = (y: number) => setParams({ y: String(y) });
  return (
    <div className="o-list-view o-pa o-pa-occ o-pa-dts" data-bureau="payroll">
      <ControlPanel start={<Breadcrumbs crumbs={[{ label: label(a.action.titleKey) }]} />} />
      <div className="o-content">
        <p className="o-pa-help o-pa-intro">
          {t('dts.intro')}
          <InfoHint label={label(a.action.titleKey)}>{t('dts.introInfo')}</InfoHint>
        </p>
        <nav className="o-pa-occ-years" aria-label={t('occ.year')}>
          <button type="button" className="o-btn o-btn--secondary" aria-label={t('occ.yearPrev')} disabled={year <= 2000} onClick={() => setYear(year - 1)}>
            <span aria-hidden="true">{t('occ.prevSign')}</span>
          </button>
          <span className="o-pa-occ-years__now" aria-current="date">
            {year}
          </span>
          <button type="button" className="o-btn o-btn--secondary" aria-label={t('occ.yearNext')} disabled={year >= 2100} onClick={() => setYear(year + 1)}>
            <span aria-hidden="true">{t('occ.nextSign')}</span>
          </button>
        </nav>
        <YearState year={year} />
        <DeclarantCard />
        <PeopleCard />
        <PaymentsCard year={year} />
        <details className="o-pa-card o-pa-dts-choices">
          <summary>{t('dts.choices.title')}</summary>
          <ul>
            {(['payslips', 'headcount', 'columns', 'exempt', 'rate', 'reductions', 'days', 'occasional', 'empty', 'unknownReductions', 'unknownRecap', 'unknownDates', 'unknownSchema'] as const).map((k) => (
              <li key={k}>{t(`dts.choices.${k}`)}</li>
            ))}
          </ul>
        </details>
      </div>
    </div>
  );
}
