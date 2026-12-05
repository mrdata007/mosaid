// Calculateur de devis test helpers: call ops through the HTTP API (so calc.save / calc.create run their server-side
// evaluation), and turn a read line back into a save row.
import { randomUUID } from 'node:crypto';
import type { CalcEstimate, CalcLinePatch, CalcPatch } from '@erp/contract';
import type { buildServer } from '../src/server.js';
import { bearer } from './helpers.js';

type App = ReturnType<typeof buildServer>;

export interface CalcClient {
  op(name: string, token: string, input?: object): Promise<{ status: number; body: { data?: unknown; code?: string } }>;
  data<T>(name: string, token: string, input?: object): Promise<T>;
  create(token: string, input: Record<string, unknown>): Promise<string>;
  get(token: string, id: string): Promise<CalcEstimate>;
  save(token: string, e: CalcEstimate, patch: CalcPatch): Promise<number>;
  costs(token: string, e: CalcEstimate, lines: Record<string, unknown>[]): Promise<number>;
  price(token: string, e: CalcEstimate, input: Record<string, unknown>): Promise<number>;
}

export function makeCalcClient(app: App, logs: string[] = []): CalcClient {
  const op = async (name: string, token: string, input: object = {}) => {
    const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload: input });
    return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
  };
  const data = async <T>(name: string, token: string, input: object = {}): Promise<T> => {
    const r = await op(name, token, input);
    if (r.status !== 200) throw new Error(`${name}: ${r.status} ${r.body.code}${r.status === 500 ? ' ' + logs.slice(-2).join(' ') : ''}`);
    return r.body.data as T;
  };
  return {
    op,
    data,
    create: async (token, input) => (await data<{ id: string }>('calc.create', token, { clientEventId: randomUUID(), ...input })).id,
    get: (token, id) => data<CalcEstimate>('calc.get', token, { id }),
    save: async (token, e, patch) => (await data<{ revision: number }>('calc.save', token, { id: e.id, revision: e.revision, patch })).revision,
    costs: async (token, e, lines) => (await data<{ revision: number }>('calc.costs_set', token, { id: e.id, revision: e.revision, lines })).revision,
    price: async (token, e, input) => (await data<{ revision: number }>('calc.price_set', token, { id: e.id, revision: e.revision, ...input })).revision,
  };
}

export const estimate = (app: App, token: string, id: string) => makeCalcClient(app).get(token, id);

/** A read line as the calc.save row that keeps it as it is. */
export function lineToPatch(l: CalcEstimate['lines'][number]): CalcLinePatch {
  return {
    id: l.id,
    sectionId: l.sectionId,
    position: l.position,
    kind: l.kind,
    costCategory: l.costCategory,
    label: l.label,
    unit: l.unit,
    itemId: l.itemId,
    libraryRowId: l.libraryRowId,
    rateId: l.rateId,
    inputs: Object.fromEntries(Object.entries(l.inputs).map(([k, v]) => [k, v === null ? null : trimDec(v)])),
    qtyTyped: l.qtyTyped === null ? null : trimDec(l.qtyTyped),
    qtyFormula: l.qtyFormula,
    wasteBp: l.wasteBp,
    step: l.step === null ? null : trimDec(l.step),
    publishes: l.publishes,
    publishesBasis: l.publishesBasis,
    percentBase: l.percentBase,
  };
}

/** "12.500" -> "12.5"; "3.000" -> "3" (the save schema takes at most 3 decimals, as typed). */
export function trimDec(s: string): string {
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
}
