// Editable lines inside the sheet (catalogue V-03 §5): one row per line, cells edited in place, a trash
// per row, "Ajouter un produit" under the rows. Line amounts are the server's (shown once saved).
import { parseMoney, parseQty } from './parse';
import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Money } from '../../i18n/Money';
import { formatNumber } from '../../i18n/format';
import { useLabel } from '../../shell/context';
import { Dropdown } from '../Dropdown';
import { CloseIcon, SlidersIcon } from '../icons';
import { showStubs } from '../replica';
import { LinesScan } from '../scan/LinesScan';
import { Many2One } from './Many2One';
import './lines-stack.css';
import type { FormContext, LineColumn, LinesDef, Option } from './types';

const noOptions = (): Option[] => [];
const noLineOptions = (): Option[] | undefined => undefined;
const noEnter = () => undefined;
const noMark = () => null;
const noReadOnly = () => false;
const noAutoShow = (): readonly string[] => [];
const noHidden = (): readonly string[] => [];

/** A line's figure as read: money as everywhere ("1 657,50 DH"), a quantity grouped and without a needless ",00". Only
 * what reads as a plain number is redrawn; a sentence ("30 (+2)") or the replica's cells stay as given. */
function readFigure(widget: 'number' | 'money', value: string, display: ReactNode) {
  const shown = display ?? value;
  if (!showStubs() && typeof shown === 'string' && /^-?[\d\s.,]+$/.test(shown)) {
    const money = widget === 'money' ? parseMoney(value) : null;
    if (money !== null) return <Money centimes={money} />;
    const qty = widget === 'number' ? parseQty(shown) : null;
    if (qty !== null) return <bdi dir="ltr">{formatNumber(qty, { maximumFractionDigits: 3 })}</bdi>;
  }
  return <bdi dir="ltr">{shown}</bdi>;
}

export function Cell<L>({ col, line, editable, onChange, rowLabel, ctx, sameAs, missing }: { col: LinesDef<unknown, L>['columns'][number]; line: L; editable: boolean; onChange: (l: L) => void; rowLabel: string; ctx?: FormContext; sameAs?: LineColumn<L> | undefined; missing?: boolean }) {
  const { t } = useTranslation('views');
  const label = useLabel();
  const cellId = useId();
  const errorId = useId();
  const shared = (col.useOptions ?? noOptions)();
  const own = (col.useLineOptions ?? noLineOptions)(line);
  const options = own ?? shared;
  const display = col.useDisplay?.(line);
  const named = sameAs?.useDisplay?.(line);
  const enterText = (col.useEnterText ?? noEnter)();
  const [said, setSaid] = useState<string | null>(null);
  const v = col.get(line, ctx);
  const name = `${label(col.labelKey)} ${rowLabel}`;
  const set = (x: unknown) => col.set && onChange(col.set(line, x));
  const lockedHere = (col.useReadOnly ?? noReadOnly)(line);
  const ro = !editable || !col.set || (col.readOnlyFor?.(line) ?? false) || lockedHere;

  switch (col.widget) {
    case 'amount':
      return typeof v === 'number' ? <Money centimes={v} /> : <span className="o-lines__pending">{t('form.notSaved')}</span>;
    case 'many2one': {
      const raw = (v as Option | null) ?? null;
      const opt = raw ? { value: raw.value, label: display || raw.label } : null;
      if (ro || !col.source) return <span>{opt?.label ?? ''}</span>;
      const onEnterText = enterText
        ? (text: string) => {
            setSaid(null);
            void enterText(line, text).then((r) => (typeof r === 'string' ? setSaid(r) : onChange(r)));
          }
        : undefined;
      const pick = (x: Option | null) => {
        setSaid(null);
        set(x);
      };
      return (
        <>
          <Many2One id={`${col.id}-${rowLabel}`} label={name} value={opt} onChange={pick} source={col.source} invalid={missing && !opt} {...(onEnterText ? { onEnterText } : {})} />
          {said && (
            <span className="o-lines__said" role="alert">
              {said}
            </span>
          )}
        </>
      );
    }
    case 'selection': {
      const s = typeof v === 'string' ? v : '';
      const text = options.find((o) => o.value === s)?.label ?? '';
      if (ro) return col.id === 'vat' && text ? <bdi dir="auto" className="o-tag">{text}</bdi> : <span>{text}</span>;
      return (
        <select id={cellId} name={`${col.id}-${rowLabel}`} className="o-field__input" dir={col.id === 'vat' ? 'auto' : undefined} aria-label={name} value={s} onChange={(e) => set(e.target.value || null)}>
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
      // a read line whose description only repeats the product's name says it once
      if (ro && sameAs && s.trim() === String((typeof named === 'string' && named) || (sameAs.get(line) as Option | null)?.label || '').trim()) return null;
      if (ro) return col.widget === 'number' || col.widget === 'money' ? readFigure(col.widget, s, display) : <span>{display ?? s}</span>;
      const entered = s.trim() !== '';
      const invalidQty = col.positive && entered && (parseQty(s) ?? 0) <= 0;
      const invalidPrice = col.nonnegativePrice && entered && (parseMoney(s) ?? -1) < 0;
      const message = invalidQty ? t('form.positiveQuantity') : invalidPrice ? t('form.nonnegativePrice') : null;
      return (
        <><input
          id={cellId}
          name={`${col.id}-${rowLabel}`}
          aria-invalid={message ? true : undefined}
          aria-describedby={message ? errorId : undefined}
          className="o-field__input"
          aria-label={name}
          dir={col.widget === 'number' || col.widget === 'money' ? 'ltr' : undefined}
          inputMode={col.widget === 'number' || col.widget === 'money' ? 'decimal' : undefined}
          value={s}
          onChange={(e) => set(e.target.value)}
        />
          {message && <small id={errorId} className="o-field__error" role="alert">{message}</small>}
        </>
      );
    }
  }
}

/** A cell's td; its warning (LineColumn.useMark) is an orange mark with the sentence as the cell's title. */
function ColumnHeader<D, L>({ col, draft }: { col: LineColumn<L>; draft: D }) {
  const label = useLabel();
  const suffix = col.useHeaderSuffix?.(draft) ?? null;
  return <>{suffix ? `${label(col.labelKey)} ${suffix}` : label(col.labelKey)}</>;
}

function Td<L>({ col, line, children }: { col: LineColumn<L>; line: L; children: ReactNode }) {
  const label = useLabel();
  const mark = (col.useMark ?? noMark)(line);
  return (
    <td
      role="cell"
      data-col={col.id}
      data-field-label={label(col.labelKey)}
      data-num={col.widget === 'amount' || col.widget === 'money' || col.widget === 'number' || undefined}
      data-wrap={col.wrap ? '' : undefined}
      data-mark={mark ? 'warning' : undefined}
      title={mark ?? undefined}
    >
      {children}
    </td>
  );
}

export function LinesEditor<D, L>({ def, draft, editable, onChange, error, ctx }: { def: LinesDef<D, L>; draft: D; editable: boolean; onChange: (d: D) => void; error?: string | undefined; ctx?: FormContext }) {
  const { t } = useTranslation('views');
  const label = useLabel();
  const lines = def.get(draft);
  const replace = (i: number, l: L) => onChange(def.set(draft, lines.map((x, j) => (j === i ? l : x))));
  // optional columns (V-48 / I-103): chosen per visit in the menu at the header's end, as the reference's one2many
  // (a column a total depends on is not a choice while a line has it)
  const set = (c: (typeof def.columns)[number]) => !!c.whenSet && lines.some((l) => !!c.get(l, ctx));
  const optional = def.columns.filter((c) => c.optional && !set(c));
  // the person's own choices in the menu win; otherwise 'show', or what the lines ask for (useAutoShow, e.g. Lot)
  const auto = (def.useAutoShow ?? noAutoShow)(lines);
  const [chosen, setChosen] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const isShown = (c: (typeof optional)[number]) => chosen.get(c.id) ?? (c.optional === 'show' || auto.includes(c.id));
  const shown = new Set(optional.filter(isShown).map((c) => c.id));
  const gone = (def.useHiddenColumns ?? noHidden)(lines);
  const columns = def.columns.filter((c) => (!c.optional || shown.has(c.id) || set(c)) && !gone.includes(c.id));
  const toggle = (id: string) => setChosen((m) => new Map([...m, [id, !shown.has(id)]]));
  const Extra = def.extra;
  const product = showStubs() ? undefined : def.columns.find((c) => c.id === 'product');
  // given rows (no add link, no trash): always, or for this record only (e.g. an invoice made from delivery notes)
  const fixed = typeof def.fixed === 'function' ? def.fixed(draft) : (def.fixed ?? false);

  return (
    <div className="o-lines">
      {editable && !fixed && !def.noAdd && def.scan && <LinesScan def={def} draft={draft} onChange={onChange} />}
      {/* the one sideways scroller: focusable, so the arrow keys scroll it (visual audit T2) */}
      <div className="mo-tfit" tabIndex={0} role="region" aria-label={t('form.linesRegion')}>
        {/* explicit roles: a narrow box shows the rows as cards (display grid/flex), which drops table semantics in Safari */}
        <table className="o-list o-lines__table" role="table">
          <colgroup>
            <col className="o-lines__col-handle" />
            {columns.map((c) => (
              <col key={c.id} style={c.width ? { width: `${c.width}px` } : undefined} />
            ))}
            <col className="o-lines__col-trash" />
          </colgroup>
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader" />
              {columns.map((c) => (
                <th key={c.id} role="columnheader" data-col={c.id} data-num={c.widget === 'amount' || c.widget === 'money' || c.widget === 'number' || undefined}>
                  <ColumnHeader col={c} draft={draft} />
                </th>
              ))}
              <th role="columnheader" className={optional.length > 0 ? 'o-list__opt' : undefined}>
                {optional.length > 0 && (
                  <Dropdown label={t('list.optionalColumns')} button={<SlidersIcon />} buttonClassName="o-list__opt-btn" menuClassName="o-menu o-list__opt-menu" align="end">
                    {() => (
                      <>
                        {optional.map((c) => (
                          <button key={c.id} type="button" role="menuitemcheckbox" aria-checked={shown.has(c.id)} className="o-menu__item" onClick={() => toggle(c.id)}>
                            <input type="checkbox" className="o-check o-list__opt-check" checked={shown.has(c.id)} readOnly tabIndex={-1} aria-hidden="true" />
                            {label(c.labelKey)}
                          </button>
                        ))}
                      </>
                    )}
                  </Dropdown>
                )}
              </th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            {lines.map((l, i) => (
              <tr key={def.key(l)} className="o-lines__row" role="row">
                <td className="o-lines__handle" role="cell" />
                {columns.map((c) => (
                  <Td key={c.id} col={c} line={l}>
                    <Cell col={c as never} line={l} editable={editable && !(def.lineReadOnly?.(l) ?? false)} onChange={(x) => replace(i, x as L)} rowLabel={String(i + 1)} ctx={ctx} sameAs={c.id === 'description' ? (product as never) : undefined} missing={error === 'chooseProduct' && c.id === 'product'} />
                  </Td>
                ))}
                <td className="o-lines__trash" role="cell">
                  {editable && !fixed && (
                    <button type="button" className="o-lines__delete" aria-label={`${t('form.deleteLine')} ${i + 1}`} onClick={() => onChange(def.set(draft, lines.filter((_, j) => j !== i)))}>
                      <CloseIcon />
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editable && !fixed && !def.noAdd && (
        <div className="o-lines__add">
          <button type="button" className={def.addButton ? 'o-btn o-btn--outline' : 'o-link'} onClick={() => onChange(def.set(draft, [...lines, def.newLine()]))}>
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
      {Extra && <Extra draft={draft} editable={editable} onChange={onChange} />}
      {error && (
        <div className="o-field__error" role="alert">
          {t(`form.${error}` as 'form.noLines')}
        </div>
      )}
    </div>
  );
}
