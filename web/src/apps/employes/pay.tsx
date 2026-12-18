// Employés › onglet "Paie" (payroll C2, 0952-0954): an employee's pay terms and pay facts, and the RIB the salary
// goes to. Shown only with payroll.view, and me.permissions drops every payroll code while the company switch is
// off, so the tab disappears with it. Changes need payroll.prepare. The PIN is asked on one action only: changing
// the RIB (the API client asks for it on pin_required and sends the same body again). The RIB is never shown
// back: the server keeps it sealed and answers its last four digits. No figure is computed here: the screen shows
// the amounts the person typed and the server stored. Phone first (one column at 375 px), French and Arabic.
// W4-2: the "date de référence ancienneté" (C11 / D5, proposed from the hire date); the gérant's confidential profile
// with its "assujetti CNSS" switch (C23): shown and sent by the owner only (the server refuses anyone else); a save by
// someone else sends neither, and the server keeps them.
import '../../i18n/ns/employes';
import './pay.css';
import {
  meCompany,
  payrollEmployeeProfile,
  payrollPayFactsSet,
  payrollPayTermsSet,
  payrollRibSet,
  ribDigits,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { formatMoney } from '../../i18n/format';
import { usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { DateInput } from '../../views/form/DateInput';
import { MonthInput } from '../../views/form/MonthInput';
import { moneyInput, parseMoney, normalizeNumberText } from '../../views/form/parse';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import { InfoHint } from '../../views/info/InfoHint';
import type { Employee } from './logic';

type Profile = OpOutput<typeof payrollEmployeeProfile>;
type Terms = Profile['terms'][number];
type Facts = Profile['facts'][number];
type TermsInput = OpInput<typeof payrollPayTermsSet>;
type FactsInput = OpInput<typeof payrollPayFactsSet>;

export const PAY_BASES = ['mois', 'jour', 'heure'] as const;
export const TIME_SOURCES = ['manual', 'attendance', 'timesheets'] as const;
export const CONTRACT_KINDS = ['cdi', 'cdd', 'chantier', 'autre'] as const;
export const PAY_METHODS = ['virement', 'especes', 'cheque'] as const;
export const MARITAL = ['celibataire', 'marie', 'divorce', 'veuf'] as const;
export const PAY_PROFILES = ['salarie', 'gerant'] as const;
/** Ceiling of the amount typed here, as the contract's (1 000 000 DH). */
const MAX_CENTIMES = 100_000_000;
const DOT_THOUSANDS = /\.\d{3}(?!\d)/;

/** The sealed RIB as the screen shows it: its last four digits only. */
export const ribMask = (last4: string): string => `•••• ${last4}`;

/** First day of the month of a local calendar day ("2026-11-30" -> "2026-11-01"). */
export const monthOf = (day: string): string => `${day.slice(0, 7)}-01`;
export const todayIso = (now = new Date()): string =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

/** The row in effect on `day` (rows come newest first), or null before the first one. */
export function rowInEffect<R extends { validFrom: string }>(rows: readonly R[], day: string): R | null {
  return rows.find((r) => r.validFrom <= day) ?? null;
}

export interface TermsDraft {
  month: string;
  payBasis: TermsInput['payBasis'];
  amount: string;
  timeSource: TermsInput['timeSource'];
  contractKind: TermsInput['contractKind'];
  seniorityStart: string;
  cimrMember: boolean;
  /** C23: the owner's choice; undefined = not shown, not sent (the server keeps the stored one). */
  payProfile?: (typeof PAY_PROFILES)[number];
  /** C23: "assujetti CNSS", only a gérant may be outside the CNSS. */
  cnssSubject?: boolean;
}

export type DraftError = 'pay.errors.required' | 'pay.errors.amountInvalid' | 'pay.errors.dependentsInvalid' | 'pay.errors.ribInvalid';

/** pay_terms_set from the typed draft (amount in DH as typed, comma for the centimes), or the reason it cannot go. */
export function termsInput(employeeId: string, d: TermsDraft, clientEventId: string): TermsInput | DraftError {
  if (!/^\d{4}-\d{2}$/.test(d.month) || !d.amount.trim()) return 'pay.errors.required';
  if (DOT_THOUSANDS.test(d.amount)) return 'pay.errors.amountInvalid';
  const c = parseMoney(d.amount);
  if (c === null || c < 1 || c > MAX_CENTIMES) return 'pay.errors.amountInvalid';
  return {
    clientEventId, employeeId, validFrom: `${d.month}-01`, payBasis: d.payBasis, amountCentimes: c, timeSource: d.timeSource,
    seniorityStart: d.seniorityStart || null, cimrMember: d.cimrMember, contractKind: d.contractKind,
    ...(d.payProfile === undefined ? {} : { payProfile: d.payProfile, cnssSubject: d.payProfile === 'gerant' ? d.cnssSubject !== false : true }),
  };
}

/** Anyone who has (or had) a gérant row: his pay is the owner's to change (C23, the server says the same). */
export const isGerant = (rows: readonly { payProfile: string }[]): boolean => rows.some((r) => r.payProfile === 'gerant');

export interface FactsDraft {
  month: string;
  dependents: string;
  maritalStatus: FactsInput['maritalStatus'];
  address: string;
  payMethod: FactsInput['payMethod'];
}

export function factsInput(employeeId: string, d: FactsDraft, clientEventId: string): FactsInput | DraftError {
  if (!/^\d{4}-\d{2}$/.test(d.month) || !d.dependents.trim()) return 'pay.errors.required';
  if (!/^\d{1,2}$/.test(normalizeNumberText(d.dependents)) || Number(normalizeNumberText(d.dependents)) > 20) return 'pay.errors.dependentsInvalid';
  return {
    clientEventId, employeeId, validFrom: `${d.month}-01`, dependents: Number(normalizeNumberText(d.dependents)), maritalStatus: d.maritalStatus,
    address: d.address.trim() || null, payMethod: d.payMethod,
  };
}

/** The refusal said with this screen's words. */
export type PayRefusalKey = 'pay.errors.other' | 'pay.errors.network' | 'pay.errors.forbidden' | 'pay.errors.notFound'
  | 'pay.errors.pinRequired' | 'pay.errors.invalid';

export function payRefusalKey(e: unknown): PayRefusalKey {
  if (!(e instanceof ApiFailure)) return 'pay.errors.other';
  if (e.code === 'network' || e.status >= 500) return 'pay.errors.network';
  if (e.code === 'forbidden_role') return 'pay.errors.forbidden';
  if (e.code === 'not_found') return 'pay.errors.notFound';
  if (e.code === 'pin_required') return 'pay.errors.pinRequired';
  if (e.code === 'invalid_input' || e.code === 'invalid_amount') return 'pay.errors.invalid';
  return 'pay.errors.other';
}

/**
 * One event id per body: a lost answer sent again with the same body reuses the id (the server answers the
 * first result), a changed body gets a new one (never invalid_event for a correction).
 */
function useEventFor() {
  const last = useRef<{ body: string; id: string } | null>(null);
  return (body: object): string => {
    const key = JSON.stringify(body);
    if (last.current?.body !== key) last.current = { body: key, id: crypto.randomUUID() };
    return last.current.id;
  };
}

/** Save with the shared states: busy, refusal kept on screen, toast and reload on success. */
function useSave() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const { t } = useTranslation('employes');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const sending = useRef(false);
  async function run(write: () => Promise<unknown>, onDone: () => void) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setFailure(null);
    try {
      await write();
      await queryClient.invalidateQueries();
      toast.success(t('pay.saved'));
      onDone();
    } catch (e) {
      setFailure(e);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return { busy, failure, run };
}

/** `help` stays written (a consequence, an instruction); `info`, a pure explanation, opens from the "i" (2026-12-17). */
function Field({ id, label, children, help, info }: { id: string; label: string; children: ReactNode; help?: string; info?: string }) {
  const name = (
    <label className="o-field__label" htmlFor={id}>
      {label}
    </label>
  );
  return (
    <div className="o-field o-pay__field">
      {info ? (
        <div className="o-field__head">
          {name}
          <InfoHint label={label}>{info}</InfoHint>
        </div>
      ) : (
        name
      )}
      <div className="o-field__value">{children}</div>
      {help && <p className="o-settings__desc">{help}</p>}
    </div>
  );
}

function Line({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="o-pay__line">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function Refusal({ error, draft }: { error: unknown; draft: DraftError | null }) {
  const { t } = useTranslation('employes');
  if (draft) {
    return (
      <p className="o-field__error" role="alert">
        {t(draft)}
      </p>
    );
  }
  return error !== null ? <ErrorState error={error} message={t(payRefusalKey(error))} /> : null;
}

export function useMonthLabel() {
  const { i18n } = useTranslation('employes');
  return (validFrom: string) =>
    new Intl.DateTimeFormat(i18n.language === 'ar' ? 'ar-MA' : 'fr-MA', { month: 'long', year: 'numeric', timeZone: 'UTC' })
      .format(new Date(`${validFrom}T00:00:00Z`));
}

function TermsDialog({ rec, current, rows, owner, onClose }: { rec: Employee; current: Terms | null; rows: readonly Terms[]; owner: boolean; onClose: () => void }) {
  const { t } = useTranslation('employes');
  const client = useApiClient();
  const id = useId();
  const eventFor = useEventFor();
  const save = useSave();
  const [bad, setBad] = useState<DraftError | null>(null);
  const [d, setD] = useState<TermsDraft>(() => ({
    month: todayIso().slice(0, 7),
    payBasis: current?.payBasis ?? (rec.payBasis === 'jour' || rec.payBasis === 'heure' ? rec.payBasis : 'mois'),
    amount: current ? moneyInput(current.amountCentimes) : '',
    timeSource: current?.timeSource ?? (rec.payBasis === 'jour' ? 'attendance' : 'manual'),
    contractKind: current?.contractKind ?? 'cdi',
    // Fable review (#252): the hire date is proposed for a FIRST row only; a later edit keeps an empty date empty (no
    // seniority bonus nobody chose).
    seniorityStart: current ? (current.seniorityStart ?? '') : (rec.hiredOn ?? ''),
    cimrMember: current?.cimrMember ?? false,
    // C23: the profile and the switch are sent only once the owner touches them (the server keeps them otherwise).
  }));
  // What the server keeps for the chosen month when nothing is sent: that month's row, else the latest earlier one.
  const kept = rowInEffect(rows, `${d.month}-01`);
  const profile = d.payProfile ?? kept?.payProfile ?? 'salarie';
  const cnssSubject = d.cnssSubject ?? (kept?.payProfile === 'gerant' ? kept.cnssSubject : true);
  const set = (patch: Partial<TermsDraft>) => (setD((x) => ({ ...x, ...patch })), setBad(null));
  function submit() {
    const draft = termsInput(rec.id, d, '');
    if (typeof draft === 'string') return setBad(draft);
    const { clientEventId: _unused, ...body } = draft;
    const input = { ...body, clientEventId: eventFor(body) };
    void save.run(() => client.callOp(payrollPayTermsSet, input), onClose);
  }
  return (
    <Dialog
      title={t('pay.termsTitle', { name: rec.displayName })}
      onClose={onClose}
      buttons={[
        { label: t('pay.save'), primary: true, disabled: save.busy, onClick: submit },
        { label: t('pay.cancel'), disabled: save.busy, onClick: onClose },
      ]}
    >
      <div className="o-pay__form">
        <Field id={`${id}-m`} label={t('pay.fields.validFrom')} help={t('pay.monthHelp')}>
          <MonthInput id={`${id}-m`} value={d.month} onChange={(month) => set({ month })} />
        </Field>
        <Field id={`${id}-b`} label={t('pay.fields.payBasis')}>
          <select id={`${id}-b`} className="o-field__input" value={d.payBasis} onChange={(e) => set({ payBasis: e.target.value as TermsDraft['payBasis'] })}>
            {PAY_BASES.map((x) => <option key={x} value={x}>{t(`pay.basis.${x}`)}</option>)}
          </select>
        </Field>
        <Field id={`${id}-a`} label={t(`pay.amount.${d.payBasis}`)}>
          <input id={`${id}-a`} className="o-field__input" dir="ltr" inputMode="decimal" aria-invalid={bad === 'pay.errors.amountInvalid' || undefined} value={d.amount} onChange={(e) => set({ amount: e.target.value })} />
          <span className="o-settings__desc">{t('pay.dh')}</span>
        </Field>
        <Field id={`${id}-s`} label={t('pay.fields.timeSource')}>
          <select id={`${id}-s`} className="o-field__input" value={d.timeSource} onChange={(e) => set({ timeSource: e.target.value as TermsDraft['timeSource'] })}>
            {TIME_SOURCES.map((x) => <option key={x} value={x}>{t(`pay.timeSource.${x}`)}</option>)}
          </select>
        </Field>
        <Field id={`${id}-c`} label={t('pay.fields.contractKind')}>
          <select id={`${id}-c`} className="o-field__input" value={d.contractKind} onChange={(e) => set({ contractKind: e.target.value as TermsDraft['contractKind'] })}>
            {CONTRACT_KINDS.map((x) => <option key={x} value={x}>{t(`pay.contract.${x}`)}</option>)}
          </select>
        </Field>
        <Field id={`${id}-y`} label={t('pay.fields.seniorityStart')} help={t('pay.seniorityHelp')} info={t('pay.seniorityInfo')}>
          <DateInput id={`${id}-y`} value={d.seniorityStart || null} formatHint onChange={(iso) => set({ seniorityStart: iso ?? '' })} />
        </Field>
        {owner && (
          <Field id={`${id}-p`} label={t('pay.fields.payProfile')} help={t('pay.profileHelp')} info={t('pay.profileInfo')}>
            <select id={`${id}-p`} className="o-field__input" value={profile}
              onChange={(e) => set({ payProfile: e.target.value as NonNullable<TermsDraft['payProfile']>, cnssSubject })}>
              {PAY_PROFILES.map((x) => <option key={x} value={x}>{t(`pay.profile.${x}`)}</option>)}
            </select>
          </Field>
        )}
        {owner && profile === 'gerant' && (
          <>
            <label className="o-pay__check">
              <input type="checkbox" checked={cnssSubject} onChange={(e) => set({ payProfile: profile, cnssSubject: e.target.checked })} />
              <span>{t('pay.fields.cnssSubject')}</span>
            </label>
            <p className="o-settings__desc">{t('pay.cnssSubjectHelp')}</p>
          </>
        )}
        <label className="o-pay__check">
          <input type="checkbox" checked={d.cimrMember} onChange={(e) => set({ cimrMember: e.target.checked })} />
          <span>{t('pay.fields.cimrMember')}</span>
        </label>
        <Refusal error={save.failure} draft={bad} />
      </div>
    </Dialog>
  );
}

function FactsDialog({ rec, current, onClose }: { rec: Employee; current: Facts | null; onClose: () => void }) {
  const { t } = useTranslation('employes');
  const client = useApiClient();
  const id = useId();
  const eventFor = useEventFor();
  const save = useSave();
  const [bad, setBad] = useState<DraftError | null>(null);
  const [d, setD] = useState<FactsDraft>(() => ({
    month: todayIso().slice(0, 7),
    dependents: String(current?.dependents ?? 0),
    maritalStatus: current?.maritalStatus ?? null,
    address: current?.address ?? '',
    payMethod: current?.payMethod ?? 'virement',
  }));
  const set = (patch: Partial<FactsDraft>) => (setD((x) => ({ ...x, ...patch })), setBad(null));
  function submit() {
    const draft = factsInput(rec.id, d, '');
    if (typeof draft === 'string') return setBad(draft);
    const { clientEventId: _unused, ...body } = draft;
    const input = { ...body, clientEventId: eventFor(body) };
    void save.run(() => client.callOp(payrollPayFactsSet, input), onClose);
  }
  return (
    <Dialog
      title={t('pay.factsTitle', { name: rec.displayName })}
      onClose={onClose}
      buttons={[
        { label: t('pay.save'), primary: true, disabled: save.busy, onClick: submit },
        { label: t('pay.cancel'), disabled: save.busy, onClick: onClose },
      ]}
    >
      <div className="o-pay__form">
        <Field id={`${id}-m`} label={t('pay.fields.validFrom')} help={t('pay.monthHelp')}>
          <MonthInput id={`${id}-m`} value={d.month} onChange={(month) => set({ month })} />
        </Field>
        <Field id={`${id}-d`} label={t('pay.fields.dependents')} info={t('pay.dependentsHelp')}>
          <input id={`${id}-d`} className="o-field__input" dir="ltr" inputMode="numeric" aria-invalid={bad === 'pay.errors.dependentsInvalid' || undefined} value={d.dependents} onChange={(e) => set({ dependents: e.target.value })} />
        </Field>
        <Field id={`${id}-s`} label={t('pay.fields.maritalStatus')}>
          <select id={`${id}-s`} className="o-field__input" value={d.maritalStatus ?? ''} onChange={(e) => set({ maritalStatus: (e.target.value || null) as FactsDraft['maritalStatus'] })}>
            <option value="">{t('pay.marital.none')}</option>
            {MARITAL.map((x) => <option key={x} value={x}>{t(`pay.marital.${x}`)}</option>)}
          </select>
        </Field>
        <Field id={`${id}-a`} label={t('pay.fields.address')}>
          <input id={`${id}-a`} className="o-field__input" maxLength={300} value={d.address} onChange={(e) => set({ address: e.target.value })} />
        </Field>
        <Field id={`${id}-p`} label={t('pay.fields.payMethod')}>
          <select id={`${id}-p`} className="o-field__input" value={d.payMethod} onChange={(e) => set({ payMethod: e.target.value as FactsDraft['payMethod'] })}>
            {PAY_METHODS.map((x) => <option key={x} value={x}>{t(`pay.method.${x}`)}</option>)}
          </select>
        </Field>
        <Refusal error={save.failure} draft={bad} />
      </div>
    </Dialog>
  );
}

function RibDialog({ rec, onClose }: { rec: Employee; onClose: () => void }) {
  const { t } = useTranslation('employes');
  const client = useApiClient();
  const id = useId();
  const eventFor = useEventFor();
  const save = useSave();
  const [rib, setRib] = useState('');
  const [bad, setBad] = useState<DraftError | null>(null);
  function submit() {
    const digits = ribDigits(rib);
    if (digits === null) return setBad(rib.trim() ? 'pay.errors.ribInvalid' : 'pay.errors.required');
    const body = { employeeId: rec.id, rib: digits };
    void save.run(() => client.callOp(payrollRibSet, { ...body, clientEventId: eventFor(body) }), onClose);
  }
  return (
    <Dialog
      title={t('pay.ribTitle', { name: rec.displayName })}
      onClose={onClose}
      buttons={[
        { label: t('pay.save'), primary: true, disabled: save.busy, onClick: submit },
        { label: t('pay.cancel'), disabled: save.busy, onClick: onClose },
      ]}
    >
      <div className="o-pay__form">
        <Field id={`${id}-r`} label={t('pay.fields.rib')} help={t('pay.ribHelp')}>
          <input id={`${id}-r`} className="o-field__input" dir="ltr" inputMode="numeric" autoComplete="off" maxLength={40}
            aria-invalid={bad === 'pay.errors.ribInvalid' || undefined} value={rib} onChange={(e) => (setRib(e.target.value), setBad(null))} />
        </Field>
        <Refusal error={save.failure} draft={bad} />
      </div>
    </Dialog>
  );
}

/** The "Paie" tab of the employee form (payroll.view; changes with payroll.prepare). */
export function PayPanel({ rec }: { rec: Employee }) {
  const { t } = useTranslation('employes');
  const granted = usePermissions();
  // me.company.isOwner (the database refuses anyone else, 1010): the owner's choices are drawn once it is known.
  const owner = useOp(meCompany, {}).data?.isOwner === true;
  const canEdit = granted.has('payroll.prepare') && rec.active;
  const q = useOp(payrollEmployeeProfile, { employeeId: rec.id });
  const month = useMonthLabel();
  const [open, setOpen] = useState<'terms' | 'facts' | 'rib' | null>(null);
  if (q.isPending) return <Loading rows={4} />;
  if (q.error) return <ErrorState error={q.error} message={t(payRefusalKey(q.error))} onRetry={() => void q.refetch()} />;
  const today = todayIso();
  const terms = rowInEffect(q.data.terms, today);
  const facts = rowInEffect(q.data.facts, today);
  const later = q.data.terms.filter((r) => r.validFrom > today);
  // C23: a gérant's terms are the owner's to change.
  const gerant = isGerant(q.data.terms);
  const button = (kind: 'terms' | 'facts' | 'rib', key: 'pay.editTerms' | 'pay.editFacts' | 'pay.changeRib') =>
    canEdit && (kind !== 'terms' || owner || !gerant) ? (
      <button type="button" className="o-btn o-btn--secondary" onClick={() => setOpen(kind)}>
        {t(key)}
      </button>
    ) : null;
  return (
    <div className="o-pay">
      <section className="o-pay__section" aria-labelledby="pay-terms">
        <h3 id="pay-terms" className="o-pay__title">{t('pay.terms')}</h3>
        {terms ? (
          <dl className="o-pay__list">
            <Line label={t('pay.fields.validFrom')} value={month(terms.validFrom)} />
            <Line label={t('pay.fields.payBasis')} value={t(`pay.basis.${terms.payBasis}`)} />
            <Line label={t(`pay.amount.${terms.payBasis}`)} value={<span dir="ltr">{formatMoney(terms.amountCentimes)}</span>} />
            <Line label={t('pay.fields.timeSource')} value={t(`pay.timeSource.${terms.timeSource}`)} />
            <Line label={t('pay.fields.contractKind')} value={t(`pay.contract.${terms.contractKind}`)} />
            <Line
              label={t('pay.fields.seniorityStart')}
              value={terms.seniorityStart ? (
                <>
                  <span dir="ltr">{terms.seniorityStart}</span>
                  {terms.seniorityStart === rec.hiredOn && <span className="o-settings__desc"> {t('pay.isHireDate')}</span>}
                </>
              ) : t('pay.noSeniorityDate')}
            />
            <Line label={t('pay.fields.cimrMember')} value={t(terms.cimrMember ? 'pay.yes' : 'pay.no')} />
            <Line label={t('pay.fields.payProfile')} value={t(`pay.profile.${terms.payProfile}`)} />
            {terms.payProfile === 'gerant' && <Line label={t('pay.fields.cnssSubject')} value={t(terms.cnssSubject ? 'pay.yes' : 'pay.no')} />}
          </dl>
        ) : (
          <Empty help={t('pay.emptyTerms')} />
        )}
        {later.length > 0 && (
          <ul className="o-pay__later">
            {later.map((r) => (
              <li key={r.id}>{t('pay.upcoming', { month: month(r.validFrom), amount: formatMoney(r.amountCentimes), basis: t(`pay.basis.${r.payBasis}`) })}</li>
            ))}
          </ul>
        )}
        {gerant && !owner && canEdit && <p className="o-settings__desc">{t('pay.ownerOnly')}</p>}
        <div className="o-pay__actions">{button('terms', 'pay.editTerms')}</div>
      </section>
      <section className="o-pay__section" aria-labelledby="pay-facts">
        <h3 id="pay-facts" className="o-pay__title">{t('pay.facts')}</h3>
        {facts ? (
          <dl className="o-pay__list">
            <Line label={t('pay.fields.validFrom')} value={month(facts.validFrom)} />
            <Line label={t('pay.fields.dependents')} value={<span dir="ltr">{facts.dependents}</span>} />
            <Line label={t('pay.fields.maritalStatus')} value={t(`pay.marital.${facts.maritalStatus ?? 'none'}`)} />
            <Line label={t('pay.fields.address')} value={facts.address ?? t('pay.none')} />
            <Line label={t('pay.fields.payMethod')} value={t(`pay.method.${facts.payMethod}`)} />
            <Line label={t('pay.fields.rib')} value={facts.ribLast4 ? <span dir="ltr">{ribMask(facts.ribLast4)}</span> : t('pay.noRib')} />
          </dl>
        ) : (
          <Empty help={t('pay.emptyFacts')} />
        )}
        <div className="o-pay__actions">
          {button('facts', 'pay.editFacts')}
          {button('rib', 'pay.changeRib')}
        </div>
      </section>
      {open === 'terms' && <TermsDialog rec={rec} current={terms} rows={q.data.terms} owner={owner} onClose={() => setOpen(null)} />}
      {open === 'facts' && <FactsDialog rec={rec} current={facts} onClose={() => setOpen(null)} />}
      {open === 'rib' && <RibDialog rec={rec} onClose={() => setOpen(null)} />}
    </div>
  );
}
