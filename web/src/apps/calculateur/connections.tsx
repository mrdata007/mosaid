import '../../i18n/ns/calc';
import '../../i18n/ns/views';
import {
  calcItems, productsApplyCalcCost, productsCostForCalc, productsList, projectLotsSeedFromCalc, projectsBudgetFromCalc,
  projectsCalcCompare, projectsCalcMargins, projectsList, purchaseOrdersCalcPlan, purchaseOrdersCreateFromCalc,
  runsCreateFromCalc, tenderLinesCostFromCalc, tenderLinesToCalc, type CalcEstimate, type CalcPurchaseChoice, type OpOutput,
} from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { useBridgeRights } from './bridge-rights';
import { ErrorState, Loading } from '../../views/states/states';
import { PartnerPicker } from '../partner-pick';
import { bpOf, centimesOf, qtyShow, type CalcLine } from './logic';
import { money, Refusal, useCalcWrite } from './ui';
import './calc.css';

const EMPTY_ID = '00000000-0000-4000-8000-000000000000';
const bridgeQueries = ['projects.', 'project_lots.', 'purchase_orders.', 'runs.', 'tenders.', 'tender_lines.', 'products.cost_for_calc'] as const;
const calcPath = '/a/calculateur/calculs';
type Comparison = NonNullable<OpOutput<typeof projectsCalcCompare>>;
type PurchaseLine = OpOutput<typeof purchaseOrdersCalcPlan>['lines'][number];

type PurchaseEdit = CalcPurchaseChoice & { invalidPrice?: boolean; invalidVat?: boolean };

export function FactoryCost({ e, line }: { e: CalcEstimate; line: CalcLine }) {
  const { t } = useTranslation('calc');
  const rights = useBridgeRights();
  const [open, setOpen] = useState(false);
  const [product, setProduct] = useState('');
  const client = useApiClient();
  const w = useCalcWrite(bridgeQueries);
  const allowed = rights.owner && rights.pro && !e.frozen && line.kind === 'material';
  const products = useOp(productsList, {}, { enabled: allowed && open });
  const cost = useOp(productsCostForCalc, { lineId: line.id, productId: product || EMPTY_ID }, { enabled: allowed && open && !!product });
  if (!allowed) return null;
  return <div>
    <button type="button" className="o-btn o-btn--link" aria-expanded={open} onClick={() => setOpen(!open)}>{t('bridge.factory')}</button>
    {open && <>
      <select aria-label={t('bridge.product')} value={product} onChange={ev => setProduct(ev.target.value)}>
        <option value="">{t('bridge.chooseProduct')}</option>
        {products.data?.filter(p => p.active && (!line.itemId || line.itemId === p.stockItemId)).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      {(products.isError || cost.isError) && <ErrorState error={products.error ?? cost.error} />}
      {cost.data && (cost.data.per100Centimes !== null && cost.data.per100Centimes > 0
        ? <button type="button" className="o-btn" disabled={w.busy} onClick={() => void w.run(() => client.callOp(productsApplyCalcCost,
          { id: e.id, revision: e.revision, lineId: line.id, productId: product }))}>{t('bridge.useFactory', { amount: money(cost.data.per100Centimes), count: cost.data.runs })}</button>
        : <p>{t('bridge.noHistory')}</p>)}
      {cost.data && cost.data.per100Centimes !== null && cost.data.per100Centimes > 0 && <p className="o-calc-help">{t('bridge.factoryOverhead')}</p>}
      <Refusal code={w.refusal} />
    </>}
  </div>;
}

function ProjectPicker({ id, onChange, draft }: { id: string; onChange: (id: string) => void; draft: boolean }) {
  const { t } = useTranslation('calc');
  const [search, setSearch] = useState('');
  const rows = useOp(projectsList, { filters: draft ? ['draft'] : ['open'], groupBy: null, groupKey: null, offset: 0, tagId: null, sort: { field: 'name', dir: 'asc' }, search: search ? { field: 'name', text: search } : null, limit: 60 });
  return <div>
    <label>{t('bridge.findProject')} <input type="search" maxLength={100} value={search} onChange={ev => setSearch(ev.target.value)} /></label>
    <select aria-label={t('bridge.project')} value={id} onChange={ev => onChange(ev.target.value)}>
      <option value="">{t(draft ? 'bridge.newProject' : 'bridge.chooseProject')}</option>
      {rows.data?.rows.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
    </select>
    {rows.isError && <ErrorState error={rows.error} />}
  </div>;
}

function Margins({ data }: { data: Comparison }) {
  const { t } = useTranslation('calc');
  const [templates, setTemplates] = useState(false);
  const report = useOp(projectsCalcMargins, {}, { enabled: templates });
  const rows = templates ? report.data?.map(r => ({ ...r, name: r.templateKey ?? t('bridge.noTemplate') })) : [{ ...data, name: t('bridge.thisJob'), jobs: 1 }];
  return <section>
    <h3>{t('bridge.margins')}</h3>
    <button type="button" className="o-btn" onClick={() => setTemplates(!templates)}>{t(templates ? 'bridge.byJob' : 'bridge.byTemplate')}</button>
    {templates && report.isError && <ErrorState error={report.error} />}
    {templates && report.isPending ? <Loading rows={2} /> : <div className="o-calc-table-wrap"><table className="o-calc-compare">
      <thead><tr>{(['job','jobCount','estimatedMargin','quotedMargin','actualMargin','invoiced'] as const).map(k => <th key={k}>{t(`bridge.${k}`)}</th>)}</tr></thead>
      <tbody>{rows?.map(r => <tr key={r.name}><th>{r.name}</th><td>{r.jobs}</td><td>{money(r.estimatedMarginCentimes)}</td>
        <td>{money(r.quotedMarginCentimes)}</td><td>{money(r.actualMarginCentimes)}</td><td>{money(r.invoicedHtCentimes)}</td></tr>)}</tbody>
    </table></div>}
    <p>{t('bridge.marginBasis')}</p>
  </section>;
}

function ComparisonReport({ data }: { data: Comparison }) {
  const { t } = useTranslation('calc');
  const costRows = (rows: { name: string; planned: number | null; actual: number | null }[]) =>
    <table className="o-calc-compare"><thead><tr><th>{t('bridge.category')}</th><th>{t('bridge.planned')}</th><th>{t('bridge.actual')}</th></tr></thead>
      <tbody>{rows.map(r => <tr key={r.name}><th>{r.name}</th><td>{money(r.planned)}</td><td>{money(r.actual)}</td></tr>)}</tbody></table>;
  return <section>
    <h3>{t('bridge.compare')}</h3>
    {costRows([...data.byKind.map(r => ({ name: t(`bridge.kinds.${r.kind}`), planned: r.plannedCentimes, actual: r.actualCentimes })),
      { name: t('bridge.total'), planned: data.plannedCentimes, actual: data.actualCentimes }])}
    {data.byLot && <><h3>{t('bridge.byLot')}</h3>{costRows([...data.byLot.lots.map(l => ({ name: l.name, planned: l.plannedAmountCentimes, actual: l.actualCentimes })),
      { name: t('bridge.unassigned'), planned: null, actual: data.byLot.unassignedCentimes }])}</>}
    {data.byItem.length > 0 && <><h3>{t('bridge.byItem')}</h3><table className="o-calc-compare">
      <thead><tr><th>{t('bridge.item')}</th><th>{t('bridge.plannedQty')}</th><th>{t('bridge.issued')}</th></tr></thead>
      <tbody>{data.byItem.map(i => <tr key={i.itemId}><th>{t('bridge.itemWithUnit', { name: i.name, unit: i.unit })}</th><td>{i.plannedQty === null ? t('bridge.unknown') : qtyShow(i.plannedQty)}</td><td>{qtyShow(i.issuedQty)}</td></tr>)}</tbody>
    </table></>}
    <Margins data={data} />
  </section>;
}

function PurchaseRow({ row, choice, change }: { row: PurchaseLine; choice?: PurchaseEdit; change: (update: Partial<PurchaseEdit>) => void }) {
  const { t } = useTranslation('calc');
  const [text, setText] = useState('');
  const [supplierName, setSupplierName] = useState('');
  const [itemText, setItemText] = useState('');
  const [changeSupplier, setChangeSupplier] = useState(false);
  const skipped = choice?.skip ?? row.skipped;
  const missingItem = row.kind === 'material' && !row.itemId && !skipped;
  const matches = useOp(calcItems, { search: itemText, limit: 10 }, { enabled: missingItem && itemText.length > 0 });
  const supplierId = choice?.supplierId ?? row.supplierId;
  const price = choice?.unitPriceHtCentimes ?? row.unitPriceHtCentimes;
  const vat = choice?.vatRateBp ?? row.vatRateBp;
  return <fieldset><legend>{row.label}</legend>
    <p>{t('bridge.quantities', { need: qtyShow(row.requiredQty), available: qtyShow(row.availableQty), buy: qtyShow(row.buyQty), unit: row.unit ?? '' })}</p>
    <label><input type="checkbox" checked={skipped} onChange={ev => change({ skip: ev.target.checked })} /> {t('bridge.skip')}</label>
    {missingItem && <label>{t('bridge.item')} <input type="search" value={itemText} onChange={ev => setItemText(ev.target.value)} />
      {matches.data?.map(i => <button type="button" className="o-btn" key={i.id} onClick={() => change({ itemId: i.id })}>{i.name}</button>)}</label>}
    {row.buyQty === null && !missingItem && !skipped && <p role="alert">{t('bridge.unknownUnit')}</p>}
    {row.buyQty !== '0' && !skipped && <>
      {supplierId && !changeSupplier
        ? <button type="button" className="o-btn" onClick={() => setChangeSupplier(true)}>{t('bridge.changeSupplier', { name: supplierName || row.supplierName })}</button>
        : <PartnerPicker side="supplier" text={text} onText={setText} onPick={s => { setSupplierName(s.name); setChangeSupplier(false); change({ supplierId: s.id }); }}
            labels={{ field: t('bridge.supplier'), placeholder: t('bridge.searchSupplier'), loading: t('bridge.searching'), none: t('bridge.noMatch'), failed: t('errors.loadReload') }} />}
      <label>{t('bridge.unitPrice')} <input inputMode="decimal" defaultValue={price === null ? '' : (price / 100).toFixed(2)}
        aria-invalid={choice?.invalidPrice} onChange={ev => {
          const amount = centimesOf(ev.target.value);
          change({ unitPriceHtCentimes: amount ?? undefined, invalidPrice: amount === null || amount > 1_000_000_000_000 });
        }} /></label>
      <label>{t('bridge.vat')} <input inputMode="decimal" defaultValue={vat === null ? '' : String(vat / 100)}
        aria-invalid={choice?.invalidVat} onChange={ev => {
          const rate = bpOf(ev.target.value, 10000);
          change({ vatRateBp: rate ?? undefined, invalidVat: rate === null });
        }} /></label>
    </>}
  </fieldset>;
}

export function Purchases({ id }: { id: string }) {
  const { t } = useTranslation('calc');
  const [choices, setChoices] = useState<Record<string, PurchaseEdit>>({});
  const [selectedProject, setProject] = useState('');
  const [created, setCreated] = useState<string[] | null>(null);
  // Article and skip choices change the quantities (shared stock), so the plan is recomputed with them.
  const planChoices = Object.values(choices).filter(c => c.itemId || c.skip).map(c => ({ lineId: c.lineId, itemId: c.itemId, skip: c.skip }));
  const plan = useOp(purchaseOrdersCalcPlan, { id, choices: planChoices, projectId: selectedProject || null }, { keepPrevious: true });
  const client = useApiClient();
  const write = useCalcWrite(bridgeQueries);
  if (plan.isPending) return <Loading rows={3} />;
  if (plan.isError) return <ErrorState error={plan.error} />;
  const orders = created ?? plan.data.orders;
  if (orders.length > 0) return <ul>{orders.map((po,i) => <li key={po}><Link to={'/a/achats/demandes/' + po}>{t('bridge.viewOrder', { n: i + 1 })}</Link></li>)}</ul>;
  if (created || !plan.data.lines.length || plan.data.lines.every(l => l.buyQty === '0' && !l.skipped)) return <p>{t('bridge.nothingToBuy')}</p>;
  const skipped = (row: PurchaseLine) => choices[row.lineId]?.skip ?? row.skipped;
  const ready = plan.data.lines.some(row => row.buyQty !== '0' && !skipped(row)) && plan.data.lines.every(row => {
    const edit = choices[row.lineId];
    return row.buyQty === '0' || skipped(row) || (row.buyQty !== null && (row.kind === 'subcontract' || !!row.itemId)
      && !!(edit?.supplierId ?? row.supplierId) && !edit?.invalidPrice && !edit?.invalidVat
      && (edit?.unitPriceHtCentimes ?? row.unitPriceHtCentimes) !== null && (edit?.vatRateBp ?? row.vatRateBp) !== null);
  });
  return <section>
    <p>{t('bridge.purchaseHelp')}</p>
    {plan.data.lines.some(row => row.kind === 'subcontract' && !skipped(row)) && <p className="o-calc-help">{t('bridge.subcontractBill')}</p>}
    {!plan.data.projectId && <ProjectPicker id={selectedProject} onChange={setProject} draft={false} />}
    {plan.data.lines.map(row => <PurchaseRow key={row.lineId} row={row} choice={choices[row.lineId]}
      change={v => setChoices(prev => ({ ...prev, [row.lineId]: { ...prev[row.lineId], lineId: row.lineId, ...v } }))} />)}
    <button type="button" className="o-btn o-btn--primary" disabled={write.busy || !ready || !(selectedProject || plan.data.projectId)} onClick={async () => {
      const result = await write.run(() => client.callOp(purchaseOrdersCreateFromCalc, { id, projectId: plan.data.projectId ?? selectedProject, choices: Object.values(choices).map(({ lineId, itemId, supplierId, unitPriceHtCentimes, vatRateBp, skip }) => ({ lineId, itemId, supplierId, unitPriceHtCentimes, vatRateBp, skip })) }));
      if (result) setCreated(result.ids);
    }}>{t('bridge.createDrafts')}</button>
    <Refusal code={write.refusal} />
  </section>;
}

export function WonJob({ id }: { id: string }) {
  const { t } = useTranslation('calc');
  const rights = useBridgeRights();
  const [project, setProject] = useState('');
  const [purchases, setPurchases] = useState(false);
  const [runs, setRuns] = useState<number | null>(null);
  const write = useCalcWrite(bridgeQueries);
  const client = useApiClient();
  const report = useOp(projectsCalcCompare, { id }, { enabled: rights.owner && rights.pro });
  if (!rights.owner) return null;
  const seed = async (site: boolean) => {
    const r = await write.run(() => client.callOp(site ? projectLotsSeedFromCalc : projectsBudgetFromCalc, { id, projectId: project || null }));
    if (r) setProject('');
  };
  return <section className="o-calc-connections">
    {rights.pro && (report.isPending ? <Loading rows={2} /> : report.isError ? <ErrorState error={report.error} />
      : report.data ? <>
        <Link className="o-btn o-btn--outline" to={`/a/projet/projets/${report.data.projectId}`}>{t('bridge.openProject')}</Link>
        {report.data.byLot && rights.perms.has('sites.view') &&
          <Link className="o-btn o-btn--outline" to={`/a/chantiers/chantiers/${report.data.projectId}`}>{t('bridge.openSite')}</Link>}
        <ComparisonReport data={report.data} />
      </> : rights.perms.has('projects.manage') && <>
        <h3>{t('bridge.createJob')}</h3><ProjectPicker draft id={project} onChange={setProject} />
        <button type="button" className="o-btn" disabled={write.busy} onClick={() => void seed(false)}>{t('bridge.createProject')}</button>
        {rights.perms.has('sites.manage') && <button type="button" className="o-btn" disabled={write.busy} onClick={() => void seed(true)}>{t('bridge.createSite')}</button>}
      </>)}
    {rights.perms.has('purchases.manage') && rights.perms.has('stock.view_movements') && <>
      <button type="button" className="o-btn" aria-expanded={purchases} onClick={() => setPurchases(!purchases)}>{t('bridge.purchases')}</button>
      {purchases && <Purchases id={id} />}
    </>}
    {rights.pro && report.data && rights.perms.has('production.manage') && <button type="button" className="o-btn" disabled={write.busy}
      onClick={async () => { const r = await write.run(() => client.callOp(runsCreateFromCalc, { id })); if (r) setRuns(r.ids.length); }}>{t('bridge.production')}</button>}
    {runs !== null && <p role="status">{t('bridge.runs', { count: runs })}</p>}
    <Refusal code={write.refusal} />
  </section>;
}

export function TenderCalc({ tenderId }: { tenderId: string }) {
  const { t } = useTranslation('calc');
  const rights = useBridgeRights();
  const client = useApiClient();
  const navigate = useNavigate();
  const w = useCalcWrite(bridgeQueries);
  if (!rights.owner || !rights.marches || !rights.perms.has('tenders.manage')) return null;
  return <><button type="button" className="o-btn" disabled={w.busy} onClick={async () => {
    const r = await w.run(() => client.callOp(tenderLinesToCalc, { tenderId }));
    if (r) navigate(calcPath + '?id=' + r.id + '&tender=' + tenderId);
  }}>{t('bridge.tender')}</button><Refusal code={w.refusal} /></>;
}

export function TenderWriteback({ e, tenderId }: { e: CalcEstimate; tenderId: string }) {
  const { t } = useTranslation('calc');
  const rights = useBridgeRights();
  const [count, setCount] = useState<number | null>(null);
  const [noQty, setNoQty] = useState<string | null>(null);
  const client = useApiClient();
  const w = useCalcWrite(bridgeQueries);
  if (!rights.owner || !rights.marches || !rights.perms.has('tenders.manage')) return null;
  return <><button type="button" className="o-btn" disabled={w.busy} onClick={async () => {
    setNoQty(null);
    const r = await w.run(async () => {
      try {
        return await client.callOp(tenderLinesCostFromCalc, { tenderId, id: e.id, revision: e.revision });
      } catch (err) {
        // a bordereau line with no printed quantity: say which one (its price number, the only detail the server gives)
        if (err instanceof ApiFailure && err.code === 'invalid_quantity') setNoQty(err.detail ?? '');
        throw err;
      }
    });
    if (r) setCount(r.count);
  }}>{t('bridge.writeCosts')}</button>{count !== null && <p role="status">{t('bridge.costCount', { count })}</p>}{w.refusal === 'invalid_quantity' && noQty !== null ? <p className="o-calc-note" data-tone="danger" role="alert">{t('bridge.noQty', { no: noQty })}</p> : <Refusal code={w.refusal} />}</>;
}
