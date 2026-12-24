// While there is a connection, reads ahead what the depot and the sites need without one: the person's sites, their store,
// their people, the depot's stock, the open count sheets, the catalogue. One call at a time, with a cap on each list, at most
// once per WARM_EVERY_MS: a phone on a weak line is not slowed down.
import { attendanceList, attendanceMySites, attendanceSheetGet, chantiersGet, chantiersList, itemsList, LIST_MAX, locationsList, mePermissions, moroccoDay, planStatus, siteRequestsList, stockCountsGet, stockCountsLines, stockCountsList, stockOnHand, termsPending, unitsList, type OpDef, type OpInput, type OpOutput } from '@erp/contract';
import type { ApiClient } from '../api/client';
import { ApiFailure } from '../api/errors';
import { noAnswer, type Engine } from './engine';

export const WARM_EVERY_MS = 30 * 60_000;
const MAX_SITES = 10;
const MAX_SHEETS = 5;
/** 15 pages of 80: 1 200 lines of a depot or a count sheet. */
const MAX_PAGES = 15;
const NAP_MS = 60;

const page = { groupBy: null, search: null, groupKey: null, offset: 0, limit: 80 } as const;
const dayBefore = (day: string) => new Date(Date.parse(`${day}T12:00:00Z`) - 24 * 3600 * 1000).toISOString().slice(0, 10);

/** True when everything was read; false when the connection went. */
export async function warm(engine: Engine, client: ApiClient, today = moroccoDay(), nap = NAP_MS): Promise<boolean> {
  /** The answer, kept; null when refused (a right the person does not have). A lost connection ends the round. */
  async function read<T extends OpDef>(op: T, input: OpInput<T>): Promise<OpOutput<T> | null> {
    if (nap > 0) await new Promise((r) => setTimeout(r, nap));
    try {
      const out = await client.callOp(op, input);
      await engine.save(op.name, op.input.parse(input), out);
      return out;
    } catch (e) {
      if (noAnswer(e) || !(e instanceof ApiFailure) || e.status === 401 || e.status === 429) throw e;
      return null;
    }
  }
  async function whole<R>(name: string, id: string, next: (offset: number) => Promise<{ rows: R[]; total: number }>): Promise<void> {
    const rows: R[] = [];
    for (let n = 0; n < MAX_PAGES; n++) {
      if (nap > 0) await new Promise((r) => setTimeout(r, nap));
      const got = await next(rows.length);
      rows.push(...got.rows);
      if (got.rows.length === 0 || rows.length >= got.total) break;
    }
    await engine.saveWhole(name, id, rows);
  }
  const stockOf = (locationId: string) =>
    whole(stockOnHand.name, locationId, (offset) => client.callOp(stockOnHand, { ...page, filters: ['in_stock'], sort: { field: 'item', dir: 'asc' }, offset, limit: LIST_MAX, locationId })).catch((e: unknown) => {
      if (noAnswer(e)) throw e;
    });

  try {
    const granted = new Set<string>((await read(mePermissions, {})) ?? []);
    const has = (...codes: string[]) => codes.some((c) => granted.has(c));
    await read(planStatus, {});
    await read(termsPending, {});
    if (!has('stock.post', 'site_requests.draft', 'attendance.draft', 'stock.view_movements')) return true;
    if (has('stock.post', 'site_requests.draft')) {
      await read(itemsList, {});
      await read(unitsList, {});
    }
    const places = (await read(locationsList, {})) ?? [];

    const sites: { projectId: string; siteLocationId: string | null }[] = [];
    if (has('sites.view')) {
      const list = { ...page, sort: { field: 'name', dir: 'asc' } } as const;
      const own = await read(chantiersList, { ...list, filters: ['active', 'mine'] });
      const all = await read(chantiersList, { ...list, filters: ['active'] });
      sites.push(...(own?.rows.length ? own.rows : (all?.rows ?? [])).slice(0, MAX_SITES));
    } else if (has('attendance.draft')) {
      sites.push(...((await read(attendanceMySites, {})) ?? []).slice(0, MAX_SITES).map((s) => ({ projectId: s.projectId, siteLocationId: null })));
    }
    for (const s of sites) {
      if (has('sites.view')) {
        await read(chantiersGet, { projectId: s.projectId });
        await read(siteRequestsList, { ...page, filters: [], sort: { field: 'date', dir: 'desc' }, limit: 20, projectId: s.projectId });
        if (s.siteLocationId) await stockOf(s.siteLocationId);
      }
      if (has('attendance.draft')) {
        const last = await read(attendanceList, { projectId: s.projectId, statuses: [], from: null, to: dayBefore(today), limit: 1 });
        if (last?.[0]) await read(attendanceSheetGet, { projectId: s.projectId, workDate: last[0].workDate });
        await read(attendanceSheetGet, { projectId: s.projectId, workDate: today });
      }
    }

    if (has('stock.post')) for (const p of places.filter((l) => l.active && l.isDefault)) await stockOf(p.id);
    if (has('stock.post') && has('stock.view_movements')) {
      const open = await read(stockCountsList, { ...page, filters: ['draft'], sort: { field: 'date', dir: 'desc' } });
      await read(stockCountsList, { ...page, filters: [], sort: { field: 'date', dir: 'desc' } });
      for (const c of (open?.rows ?? []).slice(0, MAX_SHEETS)) {
        await read(stockCountsGet, { countId: c.id, withLines: false });
        await whole(stockCountsLines.name, c.id, (offset) => client.callOp(stockCountsLines, { countId: c.id, search: null, filter: 'all', offset, limit: 80 }));
      }
    }
    return true;
  } catch {
    return false;
  }
}
