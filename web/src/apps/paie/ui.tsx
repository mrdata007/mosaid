// Small shared pieces of the Paie screens: the run status badge, a warning in words, a refusal line, the big
// amount that shrinks to fit (never cut), the rubric names in the screen's language and the number formats.
import { isolated } from '../../i18n/format';
import { moroccoFormat, payrollRubricsList } from '@erp/contract';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { Shape, type Status } from '../../mosaid/Shape';
import { refusalDetailOf, refusalOf, warningKey, type RefusalCode, type Run, type Warning } from './logic';

const STATUS_LOOK: Record<Run['status'], { tone: string; s: Status }> = {
  brouillon: { tone: 'primary', s: 'draft' },
  verifie: { tone: 'info', s: 'info' },
  valide: { tone: 'success', s: 'ok' },
  annule: { tone: 'danger', s: 'danger' },
};

export function StatusBadge({ status }: { status: Run['status'] }) {
  const { t } = useTranslation('paie');
  const look = STATUS_LOOK[status];
  return (
    <span className="o-badge o-pa-badge" data-tone={look.tone} data-status={status}>
      <Shape s={look.s} />
      {t(`status.${status}`)}
    </span>
  );
}

export function Chip({ tone, children }: { tone: 'danger' | 'warning' | 'info' | 'neutral' | 'success'; children: ReactNode }) {
  return (
    <span className="o-pa-chip" data-tone={tone}>
      {children}
    </span>
  );
}

/** "4,48 %" from basis points. */
export function formatRate(bp: number): string {
  return isolated(`${String(Math.round(bp) / 100).replace('.', ',')} %`);
}

/** A quantity with at most two decimals, French comma ("22", "0,5", "190,25"). */
export function formatQty(n: number): string {
  return String(Math.round(n * 100) / 100).replace('.', ',');
}

/** Minutes as hours on screen: "8 h", "8 h 30". */
export function useHours() {
  const { t } = useTranslation('paie');
  return (minutes: number) => {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m === 0 ? t('fmt.hours', { h }) : t('fmt.hoursMinutes', { h, m: String(m).padStart(2, '0') });
  };
}

/** "novembre 2026" / "نونبر 2026" in the screen's language. */
export function useMonthName() {
  const { i18n } = useTranslation('paie');
  return (year: number, month: number) =>
    new Intl.DateTimeFormat(i18n.language === 'ar' ? 'ar-MA' : 'fr-MA', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
      new Date(Date.UTC(year, month - 1, 1)),
    );
}

/** The month on its own, as a heading or a row's name: « Novembre 2026 » (inside a sentence, useMonthName). */
export function useMonthTitle() {
  const name = useMonthName();
  return (year: number, month: number) => name(year, month).replace(/^./, (c) => c.toLocaleUpperCase('fr'));
}

/** A day and time of the run's history in the screen's language. */
export function useWhen() {
  const time = moroccoFormat('fr-MA', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', numberingSystem: 'latn',
  });
  return (iso: string) => time(new Date(iso));
}

/** The rubric's name in the screen's language (the company's pay_rubrics), its code while they load. */
export function useRubricLabel() {
  const { i18n } = useTranslation('paie');
  const q = useOp(payrollRubricsList, {});
  const byCode = new Map((q.data ?? []).map((r) => [r.code, r]));
  return (code: string) => {
    const r = byCode.get(code);
    if (!r) return code;
    return i18n.language === 'ar' && r.labelAr ? r.labelAr : r.labelFr;
  };
}

/** The interpolation values of a warning's sentence from its stored detail. */
export function warningParams(w: Warning): Record<string, string | number> {
  const d = w.detail;
  if (Array.isArray(d)) return { detail: d.map(String).join(', ') };
  if (typeof d === 'number' || typeof d === 'string') return { detail: d };
  if (d && typeof d === 'object') {
    const o = d as Record<string, unknown>;
    // W4-3 (1020): partial_month_divisor says the company's absence divisor.
    if (o.absence_divisor_days !== undefined) return { detail: '', divisor: Number(o.absence_divisor_days), month: Number(o.month_days ?? 26) };
    // W4-3 Fable review: partial_month_and_absence { prorated, typed, total }; declared_days_override { typed, computed }.
    const qty = (v: unknown) => String(Number(v ?? 0)).replace('.', ',');
    if (o.prorated !== undefined) return { detail: '', prorated: qty(o.prorated), typed: qty(o.typed), total: qty(o.total) };
    if (o.computed !== undefined) return { detail: '', typed: qty(o.typed), computed: qty(o.computed) };
    return { detail: '', days: String(o.attendance_days ?? 0).replace('.', ','), lines: Number(o.timesheet_lines ?? 0) };
  }
  return { detail: '' };
}

type PayrollCount = 'days' | 'halfDays' | 'workingDays' | 'removedDays' | 'removed' | 'worked' | 'clocked' | 'sheetLines' | 'absenceDays';

/** A figure with its noun. The figure is written our way (2,5); the number only picks the plural form. */
export function useCount() {
  const { t } = useTranslation('paie');
  return (key: PayrollCount, v: number) => t(`count.${key}`, { count: v, n: formatQty(v) });
}

/** A newer server may know additional rules. Never put internal parameter keys on a payslip screen. */
export function useRateName() {
  const { t } = useTranslation('paie');
  return (code: string) => t(`rateName.${code.replace(/^payroll\./, '')}`, { defaultValue: t('controle.otherRate') });
}

export function useWarningText() {
  const { t, i18n } = useTranslation('paie');
  const hours = useHours();
  const rubric = useRubricLabel();
  const rateName = useRateName();
  const some = useCount();
  return (w: Warning, scope: 'run' | 'person' = 'person') => {
    const params = warningParams(w);
    // figures with their noun: "1 jour pointé", "2 jours pointés"
    const o = w.detail && typeof w.detail === 'object' && !Array.isArray(w.detail) ? (w.detail as Record<string, unknown>) : null;
    if (w.code === 'attendance_absences' && typeof w.detail === 'number') params.detail = some('absenceDays', w.detail);
    if (w.code === 'excluded_has_time' && o) {
      params.days = some('clocked', Number(o.attendance_days ?? 0));
      params.lines = some('sheetLines', Number(o.timesheet_lines ?? 0));
    }
    if (w.code === 'partial_month_and_absence' && o) {
      params.prorated = some('days', Number(o.prorated ?? 0));
      params.total = some('removed', Number(o.total ?? 0));
    }
    if (w.code === 'overtime_not_typed' && typeof w.detail === 'number') params.detail = hours(w.detail);
    if (w.code === 'rubric_unusable' && typeof w.detail === 'string') params.detail = rubric(w.detail);
    if (w.code === 'rate_unverified') {
      const codes = Array.isArray(w.detail) ? w.detail : [w.detail];
      params.detail = codes.map((c) => rateName(String(c))).join(i18n.language === 'ar' ? '، ' : ', ');
    }
    if (w.code === 'typed_input_ignored' && Array.isArray(w.detail)) {
      params.detail = w.detail.map((f) => t(`field.${String(f).replace('.', '_') as 'full_days'}`, { defaultValue: String(f) })).join(', ');
    }
    if (w.code === 'time_source_overridden' && typeof w.detail === 'string') params.detail = t(`source.${w.detail as 'manual'}`, { defaultValue: w.detail });
    if (w.code === 'ytd_later_month_posted' && typeof w.detail === 'number') {
      params.detail = new Intl.DateTimeFormat(i18n.language === 'ar' ? 'ar-MA' : 'fr-MA', { month: 'long' }).format(new Date(2026, w.detail - 1, 1));
      if (w.blocking) return t('warn.ytd_later_month_posted_blocking', params);
    }
    // C9 (art. 219): the dated days of the previous month against the minimum (13 in 2026, payroll.public_holidays).
    if (w.code === 'holiday_pay_eligibility' && o) {
      params.days = some('worked', Number(o.previous_month_days ?? 0));
      params.min = String(o.minimum_days ?? '').replace('.', ',');
    }
    if (w.code === 'excluded_has_time' && scope === 'person') return t('warn.excluded_has_time_person', params);
    if (w.code === 'stale' && scope === 'run') return t('warn.stale', params);
    return t(warningKey(w.code), { ...params, code: w.code });
  };
}

export function WarningList({ warnings, scope = 'person' }: { warnings: readonly Warning[]; scope?: 'run' | 'person' }) {
  const { t } = useTranslation('paie');
  const text = useWarningText();
  if (warnings.length === 0) return null;
  return (
    <ul className="o-pa-warnings">
      {warnings.map((w, i) => (
        <li key={`${w.code}-${i}`} className="o-pa-warning" data-blocking={w.blocking || undefined}>
          <Shape s={w.blocking ? 'danger' : 'warn'} />
          <span>
            <span className="o-pa-warning__tag">{t(w.blocking ? 'warn.blocking' : 'warn.notice')}</span>
            {text(w, scope)}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function RefusalLine({ code, detail, validating }: { code: RefusalCode | null; detail?: string; /** the validation window: a pay run that is not checked */ validating?: boolean }) {
  const { t } = useTranslation('paie');
  if (!code) return null;
  return (
    <p className="o-pa-note" data-tone="danger" role="alert">
      {validating && code === 'invalid_transition' ? t('errors.not_checked') : detail ? t(`errors.${code}`, { detail }) : t(`errors.${code}`)}
    </p>
  );
}

export function RefusalOf({ error }: { error: unknown }) {
  return error ? <RefusalLine code={refusalOf(error)} detail={refusalDetailOf(error)} /> : null;
}

/** A big amount (net to pay): the size follows the box width, the digits never cut and never wrap inside. */
export function BigMoney({ centimes, label }: { centimes: number; label: string }) {
  return (
    <div className="o-pa-big">
      <span className="o-pa-big__label">{label}</span>
      <span className="o-pa-big__amount">
        <Money centimes={centimes} wrapCurrency />
      </span>
    </div>
  );
}

/** A label / amount row: the label wraps, the amount never does. */
export function AmountRow({ label, detail, centimes, strong }: { label: string; detail?: string; centimes: number; strong?: boolean }) {
  return (
    <div className="o-pa-row" data-strong={strong || undefined}>
      <span className="o-pa-row__label">
        {label}
        {detail && <span className="o-pa-row__detail">{detail}</span>}
      </span>
      <span className="o-pa-row__amount">
        <Money centimes={centimes} />
      </span>
    </div>
  );
}
