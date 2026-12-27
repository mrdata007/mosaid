// Paie › one person of a run: the stored preview (lines, totals, employer share), the warnings, what the run read,
// and what changed since last month (stored values compared, plus the RIB change date the server keeps). Every
// amount is the database's (payroll.run_get); nothing is added up here.
import { payrollEmployeeProfile } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useOp } from '../../api/query';
import { formatMoney } from '../../i18n/format';
import { Money } from '../../i18n/Money';
import { usePermissions } from '../../shell/context';
import { Empty } from '../../views/states/states';
import { FillDialog, usePartialMonthText, useTimeReadText } from './fill';
import { EmployeeAdvancesSection } from './payments';
import { ribChangedSince, sourceLabelKey, sourceTerms, totalOf, type Change, type Person, type Run, type RunRow } from './logic';
import { PersonPayslip } from './payslip';
import { AmountRow, BigMoney, Chip, formatQty, formatRate, useRubricLabel, WarningList } from './ui';

type Line = Person['lines'][number];

/** "22 j × 150,00 DH", "4,48 % × 6 000,00 DH", "6 ans · 10 %": what the line counts, from its stored fields. */
function useLineDetail() {
  const { t } = useTranslation('paie');
  return (l: Line): string => {
    const parts: string[] = [];
    if (l.quantity !== null && l.unit) parts.push(t(`unit.${l.unit as 'day'}`, { count: Number(l.quantity), n: formatQty(l.quantity), defaultValue: formatQty(l.quantity) }));
    if (l.rateBp !== null) parts.push(formatRate(l.rateBp));
    const detail = parts.join(' · ');
    if (l.baseCentimes === null) return detail;
    return detail ? t('line.ofBase', { detail, base: formatMoney(l.baseCentimes) }) : '';
  };
}

function LineRows({ lines, pick }: { lines: Line[]; pick: (l: Line) => number }) {
  const { t } = useTranslation('paie');
  const label = useRubricLabel();
  const detail = useLineDetail();
  // 0973 (C7): an IR line below zero is the year's IR paid back (December or the leaving month).
  const name = (l: Line) => (l.rubric === 'ir' && l.deductionCentimes < 0 ? t('line.irRegularisation') : label(l.rubric));
  return (
    <div className="o-pa-rows">
      {lines.map((l) => (
        <AmountRow key={`${l.position}-${l.rubric}`} label={name(l)} detail={detail(l) || undefined} centimes={pick(l)} />
      ))}
    </div>
  );
}

export function ChangeText({ c }: { c: Change }) {
  const { t } = useTranslation('paie');
  const money = (v: number | string | undefined) => (typeof v === 'number' ? <Money centimes={v} /> : null);
  switch (c.kind) {
    case 'new':
    case 'gone':
      return <>{t(`changes.${c.kind}`)}</>;
    case 'amount':
    case 'netToPay':
      return (
        <span className="o-pa-change">
          <span>{t(`changes.${c.kind}`)}</span>
          <span className="o-pa-change__values">
            {money(c.before)}
            <span aria-hidden="true">{t('changes.arrow')}</span>
            {money(c.after)}
          </span>
        </span>
      );
    case 'basis':
      return <>{t('changes.basis', { before: t(`basis.${c.before as 'mois'}`), after: t(`basis.${c.after as 'mois'}`) })}</>;
    case 'source':
      return <>{t('changes.source', { before: t(`source.${c.before as 'manual'}`), after: t(`source.${c.after as 'manual'}`) })}</>;
    case 'payMethod':
      return <>{t('changes.payMethod', { before: t(`method.${c.before as 'virement'}`, { defaultValue: String(c.before) }), after: t(`method.${c.after as 'virement'}`, { defaultValue: String(c.after) }) })}</>;
    case 'dependents':
      return <>{t('changes.dependents', { before: c.before, after: c.after })}</>;
  }
}

/** The RIB change date the server keeps (never the RIB). */
function RibFlag({ employeeId, prev }: { employeeId: string; prev: RunRow | null }) {
  const { t } = useTranslation('paie');
  const q = useOp(payrollEmployeeProfile, { employeeId }, { enabled: prev !== null });
  const changed = (q.data?.facts ?? []).some((f) => ribChangedSince(f.ribChangedAt, prev));
  return changed ? (
    <li>
      <Chip tone="warning">{t('changes.rib')}</Chip>
    </li>
  ) : null;
}

export function PersonCard({ run, person, changes, prev }: { run: Run; person: Person; changes: Change[]; prev: RunRow | null }) {
  const { t } = useTranslation('paie');
  const granted = usePermissions();
  const readText = useTimeReadText();
  const partialText = usePartialMonthText();
  const [filling, setFilling] = useState(false);
  const editable = granted.has('payroll.prepare') && (run.status === 'brouillon' || run.status === 'verifie');
  const terms = sourceTerms(person);
  const read = readText(person);
  const partial = partialText(person);
  const total = (k: string) => totalOf(person, k);
  // 1175: "Arrondies" (the net to pay rounded up to the whole dirham) is a gain AFTER the net, never in the gross.
  const isRounding = (l: Line) => l.rubric === 'arrondi_net';
  const gains = person.lines.filter((l) => l.kind === 'gain' && !isRounding(l));
  const rounding = person.lines.filter(isRounding);
  const refunds = person.lines.filter((l) => l.kind === 'refund');
  const deductions = person.lines.filter((l) => l.kind === 'deduction');
  const employer = person.lines.filter((l) => l.kind === 'employer');
  const mine = changes.filter((c) => c.employeeId === person.employeeId);
  const netToPay = total('net_to_pay_centimes');

  return (
    <article className="o-pa-person" aria-labelledby="pa-person-name">
      <header className="o-pa-person__head">
        <h2 id="pa-person-name" className="o-pa-person__name">
          {person.displayName}
        </h2>
        <div className="o-pa-chips">
          {person.excludedReason ? (
            <Chip tone="neutral">{t(`excluded.reason.${person.excludedReason}`)}</Chip>
          ) : (
            terms && (
              <>
                <Chip tone="info">{t(`basis.${terms.payBasis}`)}</Chip>
                <Chip tone="neutral">{t(`source.${sourceLabelKey(terms, person.typed)}`)}</Chip>
              </>
            )
          )}
        </div>
        <div className="o-pa-actions">
          {editable && !person.excludedReason && (
            <button type="button" className="o-btn o-btn--primary" onClick={() => setFilling(true)}>
              {t('person.edit')}
            </button>
          )}
          {granted.has('employees.view') && (
            <Link className="o-btn o-btn--secondary" to={`/a/employes/employes/${person.employeeId}`}>
              {t('person.employeeFile')}
            </Link>
          )}
          {/* C7: the person's payslip of a posted run. */}
          {(run.status === 'valide' || Boolean(run.postedAt)) && !person.excludedReason && <PersonPayslip run={run} employeeId={person.employeeId} />}
        </div>
      </header>

      {(mine.length > 0 || prev) && (
        <section className="o-pa-card" aria-labelledby="pa-person-changes">
          <h3 id="pa-person-changes" className="o-pa-card__title">
            {t('changes.title')}
          </h3>
          <ul className="o-pa-change-list">
            {mine.map((c, i) => (
              <li key={`${c.kind}-${i}`}>
                <ChangeText c={c} />
              </li>
            ))}
            <RibFlag employeeId={person.employeeId} prev={prev} />
          </ul>
          {mine.length === 0 && <p className="o-pa-help">{t('changes.noneForPerson')}</p>}
        </section>
      )}

      <WarningList warnings={person.warnings} />

      {read && (
        <p className="o-pa-note" data-tone="info">
          {read}
        </p>
      )}
      {partial && (
        <p className="o-pa-note" data-tone="info">
          {partial}
        </p>
      )}

      {person.excludedReason ? (
        <Empty title={t('excluded.cardTitle')} help={t(`excluded.help.${person.excludedReason}`)} />
      ) : person.lines.length === 0 || !person.totals ? (
        <Empty title={t('person.notComputed')} help={t('person.notComputedHelp')} />
      ) : (
        <>
          {netToPay !== null && <BigMoney centimes={netToPay} label={t('totals.net_to_pay')} />}
          <section className="o-pa-card" aria-labelledby="pa-gains">
            <h3 id="pa-gains" className="o-pa-card__title">
              {t('person.gains')}
            </h3>
            <LineRows lines={gains} pick={(l) => l.gainCentimes} />
            {total('gross_centimes') !== null && <AmountRow label={t('totals.gross')} centimes={total('gross_centimes')!} strong />}
          </section>
          <section className="o-pa-card" aria-labelledby="pa-deductions">
            <h3 id="pa-deductions" className="o-pa-card__title">
              {t('person.deductions')}
            </h3>
            <LineRows lines={deductions} pick={(l) => l.deductionCentimes} />
            {total('net_taxable_centimes') !== null && <AmountRow label={t('totals.net_taxable')} centimes={total('net_taxable_centimes')!} />}
            {total('net_centimes') !== null && <AmountRow label={t('totals.net')} centimes={total('net_centimes')!} strong />}
            {rounding.length > 0 && <LineRows lines={rounding} pick={(l) => l.gainCentimes} />}
          </section>
          {refunds.length > 0 && (
            <section className="o-pa-card" aria-labelledby="pa-refunds">
              <h3 id="pa-refunds" className="o-pa-card__title">
                {t('person.refunds')}
              </h3>
              <LineRows lines={refunds} pick={(l) => l.gainCentimes} />
            </section>
          )}
          <section className="o-pa-card" aria-labelledby="pa-employer">
            <h3 id="pa-employer" className="o-pa-card__title">
              {t('person.employer')}
            </h3>
            <LineRows lines={employer} pick={(l) => l.employerCentimes} />
            {total('employer_total_centimes') !== null && <AmountRow label={t('totals.employer_total')} centimes={total('employer_total_centimes')!} strong />}
          </section>
          <dl className="o-pa-facts">
            {person.totals.days_declared !== undefined && (
              <div>
                <dt>{t('person.daysDeclared')}</dt>
                <dd dir="ltr">{formatQty(person.totals.days_declared)}</dd>
              </div>
            )}
            {person.totals.seniority_years !== undefined && (
              <div>
                <dt>{t('person.seniority')}</dt>
                <dd>{t('person.years', { count: Number(person.totals.seniority_years), n: formatQty(person.totals.seniority_years) })}</dd>
              </div>
            )}
          </dl>
        </>
      )}
      {filling && <FillDialog run={run} person={person} onClose={() => setFilling(false)} />}
      <EmployeeAdvancesSection employeeId={person.employeeId} employeeName={person.displayName} />
    </article>
  );
}
