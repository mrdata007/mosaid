import {
  projectsBudgetFromCalc, projectLotsSeedFromCalc, projectsCalcCompare, projectsCalcMargins, purchaseOrdersCalcPlan,
  purchaseOrdersCreateFromCalc, productsCostForCalc, productsApplyCalcCost, runsCreateFromCalc,
  tenderLinesToCalc, tenderLinesCostFromCalc, tenderLinesPriceFromCalc,
} from '@erp/contract';
import { registerOp, type RegistryEntry } from '../op-registry.js';
import { idOf } from '../rows.js';

const costs = ['calc.price', 'costs.view'] as const;
const purchase = { allOf: [...costs, 'purchases.manage', 'stock.view_movements'] };
const tender = { allOf: [...costs, 'tenders.manage'] };
const value = (rows: Record<string, unknown>[]) => rows[0]?.v as never;
const ids = (rows: Record<string, unknown>[]) => ({ ids: rows[0]?.ids as string[] });
const project = (rows: Record<string, unknown>[]) => ({ projectId: String(rows[0]?.id) });
export const CALC_CONNECTION_ENTRIES: readonly RegistryEntry[] = [
  registerOp(projectsBudgetFromCalc, {
    sql: 'SELECT app.project_budget_from_calc($1,$2) AS id', params: i => [i.id,i.projectId],
    guard: { allOf: [...costs, 'projects.manage'] }, map: project,
  }),
  registerOp(projectLotsSeedFromCalc, {
    sql: 'SELECT app.project_lots_seed_from_calc($1,$2) AS id', params: i => [i.id,i.projectId],
    guard: { allOf: [...costs, 'projects.manage', 'sites.manage'] }, map: project,
  }),
  registerOp(projectsCalcCompare, { sql: 'SELECT app.projects_calc_compare($1) AS v', params: i => [i.id], guard: { allOf: costs }, map: value }),
  registerOp(projectsCalcMargins, { sql: 'SELECT app.projects_calc_margins() AS v', params: () => [], guard: { allOf: costs }, map: value }),
  registerOp(purchaseOrdersCalcPlan, {
    sql: 'SELECT app.calc_purchase_plan($1,$2::jsonb,$3) AS v', params: i => [i.id,JSON.stringify(i.choices),i.projectId], guard: purchase, map: value,
  }),
  registerOp(purchaseOrdersCreateFromCalc, {
    sql: 'SELECT app.purchase_orders_create_from_calc($1,$2,$3::jsonb) AS ids',
    params: i => [i.id,i.projectId,JSON.stringify(i.choices)], guard: purchase, map: ids,
  }),
  registerOp(productsCostForCalc, {
    sql: 'SELECT app.product_cost_for_calc($1,$2) AS v', params: i => [i.lineId,i.productId], guard: { allOf: costs }, map: value,
  }),
  registerOp(productsApplyCalcCost, {
    sql: 'SELECT app.product_apply_calc_cost($1,$2,$3,$4) AS revision', params: i => [i.id,i.revision,i.lineId,i.productId],
    guard: { allOf: costs }, map: rows => ({ revision: Number(rows[0]?.revision) }),
  }),
  registerOp(runsCreateFromCalc, {
    sql: 'SELECT app.runs_create_from_calc($1) AS ids', params: i => [i.id], guard: { allOf: [...costs,'production.manage'] }, map: ids,
  }),
  registerOp(tenderLinesToCalc, { sql: 'SELECT app.tender_lines_to_calc($1) AS id', params: i => [i.tenderId], guard: tender, map: idOf }),
  registerOp(tenderLinesCostFromCalc, {
    sql: 'SELECT app.tender_lines_cost_from_calc($1,$2,$3) AS count', params: i => [i.tenderId,i.id,i.revision], guard: tender, map: rows => ({ count: Number(rows[0]?.count) }),
  }),
  registerOp(tenderLinesPriceFromCalc, {
    sql: 'SELECT app.tender_line_price_from_calc($1,$2) AS price', params: i => [i.lineId,i.marginBp], guard: tender, map: rows => ({ unitPriceCentimes: Number(rows[0]?.price) }),
  }),
];
