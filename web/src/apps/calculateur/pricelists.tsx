// Calculateur › Listes de prix (calc.price): the company's own supplier price lists (« Liste <fournisseur> <date> », imported from
// the supplier's Excel / CSV file by the importer: columns mapped by the person, errors shown line by line before anything is
// kept), and the picker of a line (inside the cost picker of the editor): which list this calculation looks at, then one tap
// puts a row's price on a line of the same unit. Prices are the company's, in dirhams HT, Western digits; never shown without
// calc.price, never sent to a model. Old lists are kept; a re-import of the same supplier and day updates the rows.
import { calcPriceListRows, calcPriceListSelect, calcPriceListUseLine, calcPriceLists, type CalcEstimate, type z, type CalcPriceListRow } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { canImport } from '../../views/import/access';
import { importHref, loadImportRoute } from '../../views/import/route';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import type { CalcLine } from './logic';
import { cat, money, Refusal, SP, useCalcWrite } from './ui';
import './calc.css';

type Row = z.infer<typeof CalcPriceListRow>;
export const PRICE_LISTS_PATH = '/a/calculateur/listes-prix';

/** The units a person may write for the same thing (« unité » = « u »): the server's own rule (app._calc_unit_norm). */
export const unitNorm = (u: string | null): string =>
  ({ unité: 'u', unite: 'u', pièce: 'u', piece: 'u', m3: 'm³', m2: 'm²' } as Record<string, string>)[(u ?? '').trim().toLowerCase()] ?? (u ?? '').trim().toLowerCase();

/** A row may become the cost of a line when the units agree; a row or a line with no unit fits (no silent conversion otherwise). */
export const unitFits = (rowUnit: string | null, lineUnit: string | null): boolean => rowUnit === null || lineUnit === null || unitNorm(rowUnit) === unitNorm(lineUnit);

/** One row of a list: reference, designation, unit price HT per unit, VAT, the row's supplier and date when the file had them. */
function RowFigures({ r }: { r: Row }) {
  const { t } = useTranslation('calc');
  const price = money(r.unitCostCentimes);
  return (
    <>
      <span>{r.designation}</span>
      {SP}
      {r.ref && <bdi dir="ltr" className="o-calc-help">{t('lists.ref', { ref: r.ref })}</bdi>}
      {SP}
      <bdi dir="ltr">{r.unit ? t('lists.price', { price, unit: r.unit }) : t('lists.priceAnyUnit', { price })}</bdi>
      {r.vatRateBp !== null && <>{SP}<bdi dir="ltr" className="o-calc-help">{t('lists.vat', { rate: cat(r.vatRateBp / 100) })}</bdi></>}
      {r.supplier && <>{SP}<span className="o-calc-help">{t('lists.supplierRow', { supplier: r.supplier })}</span></>}
      {r.priceDate && <>{SP}<bdi dir="ltr" className="o-calc-help">{t('lists.priceDate', { date: r.priceDate })}</bdi></>}
    </>
  );
}

/** The rows of one list, searchable (the page lets the person check what an import made). */
function ListRows({ listId }: { listId: string }) {
  const { t } = useTranslation('calc');
  const [text, setText] = useState('');
  const q = useOp(calcPriceListRows, { listId, search: text.trim().slice(0, 64), limit: 50 });
  return (
    <div className="o-calc-base-picker">
      <input className="o-field__input" type="search" aria-label={t('lists.search')} placeholder={t('lists.search')} value={text} onChange={(x) => setText(x.target.value)} />
      {q.isPending ? <Loading rows={2} /> : q.isError ? <ErrorState error={q.error} message={t('errors.load')} /> : q.data.length === 0 ? <p>{t('lists.noRow')}</p> : (
        <ul className="o-calc-options">
          {q.data.map((r) => (
            <li key={r.id} className="o-calc-hint"><RowFigures r={r} /></li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function PriceListsPage() {
  const { t } = useTranslation('calc');
  const a = useAction();
  const label = useLabel();
  const granted = usePermissions();
  const navigate = useNavigate();
  const location = useLocation();
  const lists = useOp(calcPriceLists, { estimateId: null });
  const [open, setOpen] = useState<string | null>(null);
  const importable = canImport(granted, 'calc_price_list');
  const go = (value: 'new' | 'recent') => void loadImportRoute().then(() => navigate(importHref(location.search, value)));

  let body;
  if (lists.isPending) body = <Loading rows={4} />;
  else if (lists.isError) body = <ErrorState error={lists.error} onRetry={() => void lists.refetch()} message={t('errors.load')} />;
  else
    body = (
      <section className="o-calc-panel" aria-labelledby="calc-price-lists">
        <h2 id="calc-price-lists" className="o-calc-h2">{t('lists.title')}</h2>
        <p className="o-calc-help">{t('lists.intro')}</p>
        <div className="o-calc-quick">
          {importable ? (
            <>
              <button type="button" className="o-btn o-btn--primary" onClick={() => go('new')}>{t('lists.import')}</button>
              <button type="button" className="o-btn" onClick={() => go('recent')}>{t('lists.recent')}</button>
            </>
          ) : (
            <p className="o-calc-note" data-tone="info">{t('lists.noImportRight')}</p>
          )}
        </div>
        {lists.data.length === 0 ? (
          <Empty title={t('lists.emptyTitle')} help={t('lists.emptyHelp')} />
        ) : (
          <ul className="o-calc-cards">
            {lists.data.map((l) => (
              <li key={l.id}>
                <div className="o-calc-card">
                  <span className="o-calc-card__body">
                    <span className="o-calc-card__title">{l.name}</span>
                    <span className="o-calc-card__customer">
                      <bdi dir="ltr">{t('lists.rows', { n: l.rows })}</bdi>
                      {l.sourceFile && <>{SP}<bdi dir="ltr">{t('lists.source', { file: l.sourceFile })}</bdi></>}
                    </span>
                  </span>
                  <button type="button" className="o-btn o-btn--link" aria-expanded={open === l.id} onClick={() => setOpen(open === l.id ? null : l.id)}>
                    {open === l.id ? t('lists.hide') : t('lists.open')}
                  </button>
                </div>
                {open === l.id && <ListRows listId={l.id} />}
              </li>
            ))}
          </ul>
        )}
      </section>
    );
  return (
    <div className="o-list-view o-calc">
      <ControlPanel start={<Breadcrumbs crumbs={[{ label: label(a.action.titleKey) }]} />} />
      <div className="o-content">{body}</div>
    </div>
  );
}

/**
 * In the cost picker of a line: the lists of the company, the one this calculation looks at (a choice of the calculation,
 * kept for its versions), and its rows to search; one tap uses a row of the line's unit as the line's cost.
 */
export function PriceListPicker({ e, l, onDone }: { e: CalcEstimate; l: CalcLine; onDone: () => void }) {
  const { t } = useTranslation('calc');
  const client = useApiClient();
  const write = useCalcWrite();
  const lists = useOp(calcPriceLists, { estimateId: e.id });
  const [text, setText] = useState('');
  const chosen = (lists.data ?? []).find((x) => x.selected) ?? null;
  const rows = useOp(calcPriceListRows, { listId: chosen?.id ?? '', search: text.trim().slice(0, 64), limit: 30 }, { enabled: chosen !== null });
  if (lists.isPending) return <Loading rows={1} />;
  if (lists.isError) return <ErrorState error={lists.error} message={t('errors.load')} />;
  const pick = (listId: string) => void write.run(() => client.callOp(calcPriceListSelect, { id: e.id, listId: listId === '' ? null : listId }));
  return (
    <div className="o-calc-base-picker" data-testid="price-list-picker">
      <h5>{t('lists.picker.title')}</h5>
      {lists.data.length === 0 ? (
        <p className="o-calc-help">
          {t('lists.picker.noLists')}{SP}
          <Link to={PRICE_LISTS_PATH}>{t('lists.picker.goImport')}</Link>
        </p>
      ) : (
        <>
          <label className="o-field__label">
            {t('lists.picker.list')}
            <select className="o-field__input" value={chosen?.id ?? ''} disabled={e.frozen || write.busy} onChange={(x) => pick(x.target.value)}>
              <option value="">{t('lists.picker.none')}</option>
              {lists.data.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          </label>
          {chosen && (
            <>
              <input className="o-field__input" type="search" aria-label={t('lists.search')} placeholder={t('lists.search')} value={text} onChange={(x) => setText(x.target.value)} />
              <p className="o-calc-help">{t('lists.picker.help')}</p>
              {rows.isError && <ErrorState error={rows.error} message={t('errors.load')} />}
              {rows.data && rows.data.length === 0 && <p>{t('lists.noRow')}</p>}
              {(rows.data ?? []).map((r) => {
                const fits = unitFits(r.unit, l.unit);
                return (
                  <p key={r.id} className="o-calc-hint">
                    <RowFigures r={r} />
                    {fits && (
                      <>
                        {SP}
                        <button type="button" className="o-btn o-btn--link" disabled={write.busy || e.frozen}
                          onClick={async () => { if (await write.run(() => client.callOp(calcPriceListUseLine, { id: e.id, revision: e.revision, lineId: l.id, rowId: r.id }))) onDone(); }}>
                          {t('lists.picker.use')}
                        </button>
                      </>
                    )}
                  </p>
                );
              })}
              {(rows.data ?? []).some((r) => !unitFits(r.unit, l.unit)) && <p className="o-calc-help">{t('lists.picker.unitHelp', { unit: l.unit ?? '' })}</p>}
            </>
          )}
        </>
      )}
      <Refusal code={write.refusal} />
    </div>
  );
}
