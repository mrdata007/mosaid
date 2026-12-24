// What may be kept on the phone, and what is taken out first. Boss's rule (2026-12-24): names and quantities, no money.
// Nothing is kept unless its op is listed here. Every amount in centimes becomes null; people's and companies' contacts of a
// site, its position and the sheets' bank details are emptied. A page of documents (quotes, invoices, pay) is never listed.
import { attendanceList, attendanceMySites, attendanceSheetGet, chantiersGet, chantiersList, itemsList, locationsList, mePermissions, planStatus, siteRequestsGet, siteRequestsList, stockCountsGet, stockCountsLines, stockCountsList, stockOnHand, termsPending, transfersGet, transfersList, unitsList, type OpDef, type OpOutput } from '@erp/contract';

type Clean<T extends OpDef> = (data: OpOutput<T>) => OpOutput<T> | undefined;
export interface ReadRule {
  op: OpDef;
  /** undefined = this answer is not kept. */
  clean?: (data: never) => unknown;
}
const rule = <T extends OpDef>(op: T, clean?: Clean<T>): [string, ReadRule] => [op.name, { op, ...(clean ? { clean: clean as ReadRule['clean'] } : {}) }];

export const READS: ReadonlyMap<string, ReadRule> = new Map([
  rule(mePermissions),
  rule(planStatus, (p) => ({ state: p.state, access: p.access, daysLeft: null, trialEndsOn: null, isOwner: p.isOwner, ...(p.tier ? { tier: p.tier } : {}) })),
  // documents still to accept are read with a connection
  rule(termsPending, (a) => (a.docs.length === 0 ? a : undefined)),
  rule(itemsList, (items) => items.map((i) => ({ ...i, saleVatRateBp: null }))),
  rule(unitsList),
  rule(locationsList),
  rule(chantiersList),
  rule(chantiersGet, (s) => s && { ...s, clientContact: '', architect: '', designOffice: '', controlOffice: '', safetyOfficer: '', latitude: null, longitude: null }),
  rule(siteRequestsList),
  rule(siteRequestsGet),
  rule(attendanceMySites),
  rule(attendanceList),
  rule(attendanceSheetGet),
  rule(stockOnHand),
  rule(stockCountsList),
  rule(stockCountsGet),
  rule(stockCountsLines),
  rule(transfersList),
  rule(transfersGet),
]);

/** Every "...Centimes" becomes null, however deep. */
export function noMoney<T>(value: T): T {
  if (Array.isArray(value)) return value.map(noMoney) as T;
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, /centimes$/i.test(k) ? null : noMoney(v)])) as T;
}

/** The copy to keep, or undefined: not this one. */
export function copyOf(name: string, data: unknown): unknown {
  const r = READS.get(name);
  if (!r) return undefined;
  const cleaned = r.clean ? r.clean(data as never) : data;
  return cleaned === undefined ? undefined : noMoney(cleaned);
}

/** Copies older than this are not shown and are erased. */
export const KEEP_DAYS = 7;
export const KEEP_MS = KEEP_DAYS * 24 * 3600 * 1000;
