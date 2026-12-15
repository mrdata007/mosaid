// Projets (W8): small pure helpers. Hours are typed "h:mm" and sent as whole minutes; every figure (minutes,
// centimes, counts, margins) comes from the server: nothing here adds up a total.
import { i18n } from '../../i18n';
import { formatNumber } from '../../i18n/format';
import { formatDateValue } from '../../views/list/widgets';
import type { LabelKey } from '../registry';
import { normalizeNumberText } from '../../views/form/parse';

/** Minutes -> "hh:mm" as the reference shows hours (PR-30 "00:00"); null stays empty. */
export function formatMinutes(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined) return '';
  const sign = minutes < 0 ? '-' : '';
  const m = Math.abs(Math.trunc(minutes));
  return `${sign}${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/**
 * "h:mm" (or whole hours "3") -> minutes; '' -> null; anything else (letters, mm >= 60, negative) -> NaN.
 * The server bounds the value (1..1440 for a line, 0..10 000 000 for a budget).
 */
export function parseHours(text: string): number | null {
  const t = normalizeNumberText(text);
  if (t === '') return null;
  let m = /^(\d{1,6}):([0-5]\d)$/.exec(t);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  m = /^(\d{1,6})$/.exec(t);
  if (m) return Number(m[1]) * 60;
  return Number.NaN;
}

/** The company's day (Casablanca) as YYYY-MM-DD: a timesheet line may not be in the future. */
export function todayCasablanca(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** Field errors of a timesheet line before it is sent (rule 6: h:mm, no future day). */
export function lineErrors(d: { workDate: string | null; hours: string }, today: string): Record<string, 'required' | 'invalidNumber'> {
  const out: Record<string, 'required' | 'invalidNumber'> = {};
  if (!d.workDate) out.workDate = 'required';
  else if (d.workDate > today) out.workDate = 'invalidNumber';
  const min = parseHours(d.hours);
  if (min === null) out.hours = 'required';
  else if (!Number.isInteger(min) || min < 1 || min > 1440) out.hours = 'invalidNumber';
  return out;
}

/**
 * G12: while a line is being corrected, an error already shown goes as soon as its value is valid (it may change, e.g.
 * "required" -> "invalidNumber"); an error not shown yet waits for the next "Ajouter" (no red while typing).
 */
export function remainingErrors<E extends string>(shown: Record<string, E>, now: Record<string, E>): Record<string, E> {
  const out: Record<string, E> = {};
  for (const k of Object.keys(shown)) if (now[k]) out[k] = now[k];
  return out;
}

export type ProjectStatus = 'draft' | 'accepted' | 'closed' | 'cancelled';
export type Health = 'on_track' | 'at_risk' | 'off_track' | 'on_hold' | 'done';
export type TaskStateId = 'in_progress' | 'changes_requested' | 'approved' | 'done' | 'cancelled';

const p = (s: string) => `projet:${s}` as LabelKey;

/** The reference's dot colours (PR-01 status menu); null = grey circle. */
export const HEALTH_TONE: Record<Health, 'success' | 'warning' | 'danger' | 'neutral' | 'info'> = {
  on_track: 'success',
  at_risk: 'warning',
  off_track: 'danger',
  on_hold: 'info',
  done: 'neutral',
};
export const HEALTHS: readonly Health[] = ['on_track', 'at_risk', 'off_track', 'on_hold', 'done'];
export const TASK_STATES: readonly TaskStateId[] = ['in_progress', 'changes_requested', 'approved', 'done', 'cancelled'];
export const healthKey = (h: Health) => p(`health.${h}`);
export const statusKey = (s: ProjectStatus) => p(`status.${s}`);
export const stateKey = (s: TaskStateId) => p(`taskState.${s}`);

/** G12: a task's one status as words: its board column, with "Annulé" beside it for a cancelled task. */
export function stageText(r: { stageName: string; state: TaskStateId }): string {
  return r.state === 'cancelled' ? `${r.stageName} · ${i18n.t('taskState.cancelled', { ns: 'projet' })}` : r.stageName;
}

/** A closed or cancelled project is read-only (the server answers project_closed). */
export const isFrozen = (status: ProjectStatus) => status === 'closed' || status === 'cancelled';

/** The lifecycle buttons a project shows (rule 2), by its status and the caller's rights from projects.get. */
export function lifecycleButtons(r: { status: ProjectStatus; canManage: boolean; canClose: boolean }): ('accept' | 'close' | 'cancel' | 'reopen')[] {
  const out: ('accept' | 'close' | 'cancel' | 'reopen')[] = [];
  if (r.status === 'draft' && r.canManage) out.push('accept');
  if (r.status === 'accepted' && r.canClose) out.push('close');
  if ((r.status === 'draft' || r.status === 'accepted') && r.canClose) out.push('cancel');
  if (r.status === 'closed' && r.canClose) out.push('reopen');
  return out;
}

/** "À valider" of one project (rule 3 of W8a: the link under project_not_closable). */
export function toValidatePath(projectName: string): string {
  return `/a/projet/a-valider?f=draft&q=${encodeURIComponent(`project:${projectName}`)}`;
}

/** The board of one project (PR-T05). */
export const boardPath = (projectId: string) => `/a/projet/taches-projet?p=${encodeURIComponent(projectId)}`;

/** Journal: the next page starts before the last item shown (rule 7). */
export function nextBefore(items: readonly { at: string; itemId: string }[]): { at: string; itemId: string } | null {
  const last = items[items.length - 1];
  return last ? { at: last.at, itemId: last.itemId } : null;
}

/** A line with a labour value of 0: the employee has no hourly cost (orange flag; cost viewers only). */
export const missingCost = (labourCentimes: number | null) => labourCentimes === 0;

/** Margin in basis points -> "77,15 %". */
export function formatBp(bp: number | null): string {
  if (bp === null) return '';
  return `${formatNumber(bp / 100, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} %`;
}

/** Initial of a name for a drawn avatar. */
export const initial = (name: string) => name.trim().charAt(0).toUpperCase();

/** 0730: plain label for a project's cost-basis marker ("Valorisé TTC (avant le …)" / "Passé en hors taxe le …"). */
export function costBasisMarkerText(marker: 'ttc_before_switch' | 'restated_at_switch' | null | undefined, switchDate: string | null | undefined): string | null {
  if (!marker || !switchDate) return null;
  const date = formatDateValue(switchDate);
  if (marker === 'ttc_before_switch') return i18n.t('costBasis.ttcBefore', { ns: 'projet', date });
  return i18n.t('costBasis.restated', { ns: 'projet', date });
}
