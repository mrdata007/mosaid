// Small shared pieces of the Projets screens: faces (W8a rule 5: employee faces, never a guess), the health and
// task-state dots, a refusal sentence, the labelled row of a dialog.
import { employeesFaces } from '@erp/contract';
import { useId, type ReactNode } from 'react';
import { useOp } from '../../api/query';
import { useLabel } from '../../shell/context';
import type { Many2OneSource, Option } from '../../views/form/types';
import type { LabelKey } from '../registry';
import { photoUrl } from '../ventes/produits.values';
import { projectCode } from './events';
import { HEALTH_TONE, healthKey, initial, stateKey, type Health, type TaskStateId } from './logic';

export const pk = (s: string) => `projet:${s}` as LabelKey;

/** An employee's face (the photo when the server has one, else the initial on the avatar colour). */
export function Face({ name, photo }: { name: string; photo: string | null }) {
  const src = photoUrl(photo);
  return (
    <span className="o-pj-face" title={name}>
      {src ? <img className="o-pj-face__img" src={src} alt={name} /> : <span aria-hidden="true">{initial(name)}</span>}
    </span>
  );
}

export function Faces({ people }: { people: readonly { name: string; facePhotoPath: string | null }[] }) {
  return (
    <span className="o-pj-faces">
      {people.map((p, i) => (
        <Face key={`${p.name}-${i}`} name={p.name} photo={p.facePhotoPath} />
      ))}
    </span>
  );
}

/** The reference's status circle (PR-01): grey ring when not set. */
export function HealthDot({ health }: { health: Health | null }) {
  const label = useLabel();
  const text = health ? label(healthKey(health)) : label(pk('health.none'));
  return <span className="o-pj-dot" data-tone={health ? HEALTH_TONE[health] : undefined} role="img" aria-label={text} title={text} />;
}

/** The task state circle (PR-T09 colours). */
export function StateDot({ state }: { state: TaskStateId }) {
  const label = useLabel();
  const text = label(stateKey(state));
  return <span className="o-pj-state" data-state={state} role="img" aria-label={text} title={text} />;
}

/** A refusal said in plain words (projet:errors.*). */
export function Refusal({ error }: { error: unknown }) {
  const label = useLabel();
  if (error === null || error === undefined) return null;
  return (
    <p className="o-pj-refusal" role="alert">
      {label(pk(`errors.${projectCode(error)}`))}
    </p>
  );
}

/** One labelled row of a Projets dialog. */
export function Row({ labelKey, children }: { labelKey: LabelKey; children: (id: string) => ReactNode }) {
  const label = useLabel();
  const id = useId();
  return (
    <div className="o-field">
      <label className="o-field__label" htmlFor={id}>
        {label(labelKey)}
      </label>
      <div className="o-field__value">{children(id)}</div>
    </div>
  );
}

/** The company's employees (faces), for assignees and timesheet lines. */
export function useEmployees(enabled = true) {
  return useOp(employeesFaces, {}, { enabled });
}

export const employeeSource: Many2OneSource = {
  useOptions(text) {
    const q = useEmployees();
    const t = text.trim().toLocaleLowerCase('fr');
    const all = q.data ?? [];
    const hits = t ? all.filter((e) => e.displayName.toLocaleLowerCase('fr').includes(t)) : all;
    return { options: hits.slice(0, 8).map((e): Option => ({ value: e.id, label: e.displayName })), loading: q.isPending };
  },
};

export function useEmployeeOptions(enabled = true): Option[] {
  const q = useEmployees(enabled);
  return (q.data ?? []).map((e) => ({ value: e.id, label: e.displayName }));
}
