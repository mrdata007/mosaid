// Helpers of the Fabrication / Poste function tests (control server on MOSAID_FT_CONTROL_PORT, own port range).
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { api, ok, sql, state } from './helpers.js';
import { okp } from './ui.js';

export const S = () => state().seeded;
export const uid = () => randomUUID();
export const T = String(Date.now()).slice(-6);

/** Quantity on hand of an item (every location, or one) through the page's own session. */
export async function onHand(p: Page, itemId: string, locationId?: string): Promise<number> {
  const r = await okp(p, 'stock.on_hand', { filters: [] });
  return r.rows.filter((x: any) => x.itemId === itemId && (!locationId || x.locationId === locationId)).reduce((s: number, x: any) => s + Number(x.qtyBase), 0);
}
/** A run made with the real op (as production, no browser of that role is open). */
export async function makeRun(productIdx: number, quantity: number, projectId: string | null = null): Promise<string> {
  const prod = S().products[productIdx];
  const id = (await ok('production', 'runs.create', { clientEventId: uid(), productId: prod.id, quantity, projectId })).id as string;
  // worked time must come after the run was made: the run is dated 60 days back; the worked time then sits 2-10 hours back (older is flagged « past_event »)
  await sql(`UPDATE production_runs SET created_at = now() - interval '60 days' WHERE id = $1`, [id]);
  return id;
}
/**
 * A worked step with exact minutes (the phone clock is part of the tap): start then finish `minutes` later. A fresh
 * employee at `hourlyCentimes` does it: one employee's overlapping intervals share their minutes (by design), so a
 * shared employee would make reruns drift.
 */
export async function work(runId: string, productIdx: number, stepIdx: number, hourlyCentimes: number, minutes: number): Promise<string> {
  const prod = S().products[productIdx];
  const rows = await sql<{ id: string }>(
    `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes)
     VALUES ($1, $2, 'placeholder:web', $3) RETURNING id::text AS id`,
    [state().companyId, `Ouvrier test ${uid().slice(0, 6)}`, hourlyCentimes],
  );
  const empId = rows[0]!.id;
  const end = Date.now() - (150 + Math.floor(Math.random() * 300)) * 60_000; // 2-10 hours back (older is flagged « past_event »)
  const common = { runId, stepId: prod.steps[stepIdx], employeeId: empId };
  await ok('production', 'steps.record', { clientEventId: uid(), ...common, kind: 'start', deviceAt: new Date(end - minutes * 60_000).toISOString() });
  await ok('production', 'steps.record', { clientEventId: uid(), ...common, kind: 'finish', deviceAt: new Date(end).toISOString() });
  return empId;
}
export { api, ok };
