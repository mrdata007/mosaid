// Editable lines inside the sheet (catalogue V-03 §5): one row per line, cells edited in place, a trash
// per row, "Ajouter un produit" under the rows. Line amounts are the server's (shown once saved).
import { useTranslation } from 'react-i18next';
import { Money } from '../../i18n/Money';
import { useLabel } from '../../shell/context';
import { CloseIcon } from '../icons';
import { showStubs } from '../replica';
import { Many2One } from './Many2One';
import type { LinesDef, Option } from './types';

function Cell<L>({ col, line, editable, onChange, rowLabel }: { col: LinesDef<unknown, L>['columns'][number]; line: L; editable: boolean; onChange: (l: L) => void; rowLabel: string }) {
  const { t } = useTranslation('views');
  const label = useLabel();
  const options = col.useOptions?.() ?? [];
  const display = col.useDisplay?.(line);
  const v = col.get(line);
  const name = `${label(col.labelKey)} ${rowLabel}`;
  const set = (x: unknown) => col.set && onChange(col.set(line, x));
  const ro = !editable || !col.set;

  switch (col.widget) {
    case 'amount':
      return typeof v === 'number' ? <Money centimes={v} /> : <span className="o-lines__pending">{t('form.notSaved')}</span>;
    case 'many2one': {
      const raw = (v as Option | null) ?? null;
      const opt = raw ? { value: raw.value, label: display || raw.label } : null;
      if (ro || !col.source) return <span>{opt?.label ?? ''}</span>;
      return <Many2One id={`${col.id}-${rowLabel}`} label={name} value={opt} onChange={set} source={col.source} />;
    }
    case 'selection': {
      const s = typeof v === 'string' ? v : '';
      const text = options.find((o) => o.value === s)?.label ?? '';
      if (ro) return col.id === 'vat' && text ? <span className="o-tag">{text}</span> : <span>{text}</span>;
      return (
        <select className="o-field__input" aria-label={name} value={s} onChange={(e) => set(e.target.value || null)}>
          <option value="" />
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      );
    }
    default: {
      const s = typeof v === 'string' ? v : '';
      if (ro) return <span>{s}</span>;
      return (
        <input
          className="o-field__input"
          aria-label={name}
          inputMode={col.widget === 'number' || col.widget === 'money' ? 'decimal' : undefined}
          value={s}
          onChange={(e) => set(e.target.value)}
        />
      );
    }
  }
}

export function LinesEditor<D, L>({ def, draft, editable, onChange, error }: { def: LinesDef<D, L>; draft: D; editable: boolean; onChange: (d: D) => void; error?: string | undefined }) {
  const { t } = useTranslation('views');
  const label = useLabel();
  const lines = def.get(draft);
  const replace = (i: number, l: L) => onChange(def.set(draft, lines.map((x, j) => (j === i ? l : x))));

  return (
    <div className="o-lines">
      <table className="o-list o-lines__table">
        <colgroup>
          <col className="o-lines__col-handle" />
          {def.columns.map((c) => (
            <col key={c.id} style={c.width ? { width: `${c.width}px` } : undefined} />
          ))}
          <col className="o-lines__col-trash" />
        </colgroup>
        <thead>
          <tr>
            <th />
            {def.columns.map((c) => (
              <th key={c.id} data-num={c.widget === 'amount' || c.widget === 'money' || c.widget === 'number' || undefined}>
                {label(c.labelKey)}
              </th>
            ))}
            <th />
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={def.key(l)} className="o-lines__row">
              <td className="o-lines__handle" />
              {def.columns.map((c) => (
                <td key={c.id} data-col={c.id} data-num={c.widget === 'amount' || c.widget === 'money' || c.widget === 'number' || undefined}>
                  <Cell col={c as never} line={l} editable={editable && !(def.lineReadOnly?.(l) ?? false)} onChange={(x) => replace(i, x as L)} rowLabel={String(i + 1)} />
                </td>
              ))}
              <td className="o-lines__trash">
                {editable && (
                  <button type="button" className="o-lines__delete" aria-label={`${t('form.deleteLine')} ${i + 1}`} onClick={() => onChange(def.set(draft, lines.filter((_, j) => j !== i)))}>
                    <CloseIcon />
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {editable && (
        <div className="o-lines__add">
          <button type="button" className="o-link" onClick={() => onChange(def.set(draft, [...lines, def.newLine()]))}>
            {def.addKey ? label(def.addKey) : t('form.addLine')}
          </button>
          {showStubs() &&
            def.stubLinks.map((k) => (
              <button key={k} type="button" className="o-link" aria-disabled="true">
                {label(k)}
              </button>
            ))}
        </div>
      )}
      {error && (
        <div className="o-field__error" role="alert">
          {t(`form.${error}` as 'form.noLines')}
        </div>
      )}
    </div>
  );
}
