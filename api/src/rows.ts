// Small converters from database row values to the contract's JSON shapes. No business rule here:
// only types (uuid / numeric / timestamp as text, booleans, nulls).

export const str = (v: unknown): string => String(v);
export const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
export const bool = (v: unknown): boolean => v === true;
export const int = (v: unknown): number => Number(v);
/** Timestamps: `pg` gives Date objects, PGlite may give strings. */
export const iso = (v: unknown): string => new Date(v as string).toISOString();
export const isoOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));
export const strArray = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

/** The single `id` column of a write that returns one uuid. */
export const idOf = (rows: Record<string, unknown>[]): { id: string } => ({ id: String(rows[0]?.id) });
export const ok = (): { ok: true } => ({ ok: true as const });

/** 1608: a document read with its `revision` column (asked with withRevision; null: not asked, or no longer a draft). */
export const withRevision = <T>(doc: T, rows: Record<string, unknown>[]): T =>
  (doc !== null && typeof rows[0]?.revision === 'string' ? { ...doc, revision: rows[0].revision } : doc);
/** 1608: the answer of a draft save. Its SQL gives the revision only to a caller that sent one: an older page knows no such key. */
export const savedDraft = (rows: Record<string, unknown>[]): { ok: true; revision?: string } => withRevision(ok(), rows);

/** camelCase keys of a save op -> the snake_case keys the database function expects (absent stays absent). */
export function snakeKeys(o: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) {
    if (v === undefined) continue;
    out[k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)] = v;
  }
  return out;
}

export const jsonOf = (o: Record<string, unknown>): string => JSON.stringify(snakeKeys(o));

/**
 * A document whose lines have optional keys sent only where they apply (creditLeftTtcCentimes, 1571: a posted deposit;
 * isService, 1604: a service). An empty one is left out, so every other line answers exactly as before: a page opened
 * before the update refuses an answer with a key it does not know.
 */
export function onlyWhereSet(doc: unknown, keys: readonly string[]): unknown {
  const lines = (doc as { lines?: Record<string, unknown>[] } | null)?.lines;
  for (const l of lines ?? []) for (const k of keys) if (l[k] === null) delete l[k];
  return doc;
}

/** A list read with ListQuery: one row with `total`, `list` (json_agg: null when empty) and `groups`. */
export const pageOf = (rows: Record<string, unknown>[]): never => {
  const r = rows[0] ?? {};
  return {
    rows: Array.isArray(r.list) ? r.list : [],
    total: Number(r.total ?? 0),
    groups: Array.isArray(r.groups) ? r.groups : [],
    totals: r.totals ?? null,
  } as never;
};

/** First and last ISO day of a calendar month (pure calendar arithmetic, no time zone): vat.summary { year, month }. */
export function monthDays(year: number, month: number): [string, string] {
  const prefix = String(year).padStart(4, '0') + '-' + String(month).padStart(2, '0') + '-';
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return [prefix + '01', prefix + String(last).padStart(2, '0')];
}
