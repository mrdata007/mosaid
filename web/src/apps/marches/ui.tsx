// Small shared pieces of the Marchés screens: the J-n chip (number and colour from the server), the papers ring,
// a refusal sentence, the labelled row of a dialog, the Casablanca wall-clock text field.
import { daysFromToday } from '../../lib/calendarDay';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState, type ReactNode } from 'react';
import { ApiFailure } from '../../api/errors';
import { InfoHint } from '../../views/info/InfoHint';
import { useToast } from '../../views/states/states';
import { i18n } from '../../i18n';
import { useLabel } from '../../shell/context';
import type { LabelKey } from '../registry';
import { tenderCode } from './events';
import { chipWords, deadlineTone, localText, type Chip as ChipTone } from './logic';

export const mk = (s: string) => `marches:${s}` as LabelKey;
export const mt = (key: string, values: Record<string, unknown> = {}) => i18n.t(key as never, { ns: 'marches', ...values }) as string;

/** "J-12" in the server's colour (rule 2); "Clos" grey once passed or no longer open. Nothing without a deadline. */
export function DeadlineChip({ daysLeft, chip, local }: { daysLeft: number | null; chip: ChipTone | null; local?: string | null }) {
  const days = daysFromToday(local) ?? daysLeft;
  const tone = deadlineTone(days, chip);
  const w = chipWords(days, tone);
  if (!w) return null;
  const words = w.key === 'days' ? mt('chip.days', { count: w.n }) : mt(`chip.${w.key}`);
  return (
    <span className="o-mp-deadline">
      <span className="o-mp-chip" data-tone={tone ?? undefined}>{words}</span>
      {local && <bdi dir="ltr">{localText(local)}</bdi>}
    </span>
  );
}

/** The papers ring "7 / 9" in the server's colour (ring null = no paper counted). */
export function PapersRing({ ready, total, ring }: { ready: number; total: number; ring: 'green' | 'orange' | 'red' | null }) {
  if (ring === null) return null;
  return (
    <span className="o-mp-ring" data-tone={ring} role="img" aria-label={mt('ring.label', { ready, total })} title={mt('ring.label', { ready, total })}>
      <bdi aria-hidden="true" dir="ltr">
        {mt('ring.text', { ready, total })}
      </bdi>
    </span>
  );
}

/**
 * A refusal said in plain words (marches:errors.*). keys / texts: the dialog's own sentence for a code (e.g. a
 * guarantee's invalid_date, a result before the opening), said instead of the general one.
 */
export function Refusal({ error, keys, texts }: { error: unknown; keys?: Partial<Record<string, LabelKey>>; texts?: Partial<Record<string, string>> }) {
  const label = useLabel();
  if (error === null || error === undefined) return null;
  const code = tenderCode(error);
  const raw = error instanceof ApiFailure ? error.code : code;
  const text = texts?.[raw] ?? texts?.[code] ?? null;
  const key = keys?.[raw] ?? keys?.[code] ?? mk(`errors.${code}`);
  return (
    <p className="o-mp-refusal" role="alert">
      {text ?? label(key)}
    </p>
  );
}

/** One labelled row of a Marchés dialog. */
/**
 * A labelled field. `hint` stays written under the field (a rule the user must follow, a consequence); `info` is a pure
 * explanation, behind the "i" after the label (views/info/InfoHint, Ali 2026-12-17).
 */
export function Row({ labelKey, children, hint, info }: { labelKey: LabelKey; children: (id: string) => ReactNode; hint?: LabelKey; info?: ReactNode }) {
  const label = useLabel();
  const id = useId();
  const name = label(labelKey);
  const head = (
    <label className="o-field__label" htmlFor={id}>
      {name}
    </label>
  );
  return (
    <div className="o-field">
      {info ? (
        <div className="o-field__head">
          {head}
          <InfoHint label={name} className="o-field__info">
            {info}
          </InfoHint>
        </div>
      ) : (
        head
      )}
      <div className="o-field__value">
        {children(id)}
        {hint && <span className="o-mp-hint">{label(hint)}</span>}
      </div>
    </div>
  );
}

/** A Casablanca date + hour typed as text ("16/12/2026 10:00"); the value stays text (ruling 5). */
export function LocalInput({ id, value, onChange, invalid }: { id: string; value: string; onChange: (v: string) => void; invalid?: boolean }) {
  const label = useLabel();
  return <input id={id} className="o-field__input" dir="ltr" inputMode="numeric" placeholder={label(mk('fields.localPlaceholder'))} aria-invalid={invalid || undefined} value={value} onChange={(e) => onChange(e.target.value)} />;
}

/** Runs one write: busy guard, the refusal kept for the dialog, everything read again after. */
export function useWrite() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const label = useLabel();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const sending = useRef(false);
  /** doneKey null: the write says its own outcome (e.g. "Aucune pièce ajoutée"). */
  async function run(write: () => Promise<unknown>, onDone: () => void, doneKey: LabelKey | null = mk('done')) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      await write();
      await queryClient.invalidateQueries();
      if (doneKey) toast.success(label(doneKey));
      onDone();
    } catch (e) {
      setError(e);
      await queryClient.invalidateQueries();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return { busy, error, run, setError };
}

