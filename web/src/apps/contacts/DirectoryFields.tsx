import { Link } from 'react-router';
import { ApiFailure } from '../../api/errors';
import { useLabel } from '../../shell/context';
import { ErrorState } from '../../views/states/states';
import { configKey, directoryLabel, optionsFor, pathFor, toggleId, type Entry, type Kind } from './directory-model';

export function SaveError({ error }: { error: unknown }) {
  const label = useLabel();
  if (!error) return null;
  const code = error instanceof ApiFailure ? error.code : '';
  const key = code === 'code_taken' ? 'duplicate' : code === 'stale' || code === 'invalid_event' || code === 'not_found'
    ? 'stale' : code === 'invalid_input' || code === 'invalid_transition' ? 'invalid' : null;
  return <ErrorState error={error} message={key ? label(configKey(key)) : undefined} />;
}

export function SelectEntry({ entries, kind, value, onChange, required, manage = true }: {
  entries: Entry[];
  kind: Kind;
  value: string | null;
  onChange: (id: string | null) => void;
  required?: boolean;
  manage?: boolean;
}) {
  const label = useLabel();
  const options = optionsFor(entries, kind, value ? [value] : []);
  return (
    <div className="o-directory-field">
      <label>
        {label(directoryLabel(kind))}
        <select className="o-field__input" value={value ?? ''} onChange={(ev) => onChange(ev.target.value || null)} required={required}>
          <option value="">{label(configKey(required ? 'choose' : 'none'))}</option>
          {options.map((e) => (
            <option key={e.id} value={e.id} dir="auto" disabled={!e.active}>
              {e.active ? e.name : `${e.name} · ${label(configKey('archived'))}`}
            </option>
          ))}
        </select>
      </label>
      {manage && !options.length && <Link className="o-link" to={pathFor(kind)}>{label(configKey('manage'))}</Link>}
    </div>
  );
}

export function MultiEntry({ entries, kind, ids, onChange }: {
  entries: Entry[];
  kind: 'country' | 'tag';
  ids: string[];
  onChange: (ids: string[]) => void;
}) {
  const label = useLabel();
  const options = optionsFor(entries, kind, ids);
  return (
    <fieldset className="o-directory-choices">
      <legend>{label(directoryLabel(kind))}</legend>
      {!options.length && <Link className="o-link" to={pathFor(kind)}>{label(configKey('manage'))}</Link>}
      {options.map((e) => (
        <label key={e.id}>
          <input type="checkbox" checked={ids.includes(e.id)} onChange={() => onChange(toggleId(ids, e.id))} />
          {e.details.kind === 'tag' && <span aria-hidden="true" className="o-directory-dot" data-color={e.details.color} />}
          <bdi>{e.name}</bdi>
          {!e.active && <span>{label(configKey('archived'))}</span>}
        </label>
      ))}
    </fieldset>
  );
}
