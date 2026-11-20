// Activity view (audit B4): activities.mine has no record-type filter and gives at most 80 rows a page, so the
// view reads the person's activities page after page (every type) and keeps its own type in the browser. A cap
// keeps one screen from asking forever; past it the screen says the list is cut (never a silent loss).
import type { activitiesMine, OpOutput } from '@erp/contract';

export type MinePage = OpOutput<typeof activitiesMine>;
export type MineRow = MinePage['rows'][number];

/** The op's page size (contract LIST_MAX). */
export const MINE_PAGE = 80;
/** At most this many pages per screen: 25 x 80 = 2000 activities. */
export const MINE_MAX_PAGES = 25;

export interface AllMine {
  rows: MineRow[];
  /** The server's count of every activity of the person. */
  total: number;
  /** Activities left unread (the cap was reached): the screen says so. */
  cut: boolean;
  /** How many were read (the number the "cut" sentence names). */
  read: number;
}

/** Reads the pages in order until the server's total is reached, an empty page comes back, or the cap. */
export async function loadAllMine(page: (offset: number) => Promise<MinePage>, maxPages = MINE_MAX_PAGES): Promise<AllMine> {
  const byId = new Map<string, MineRow>();
  let offset = 0;
  let total = 0;
  for (let n = 0; n < maxPages; n++) {
    const p = await page(offset);
    total = p.total;
    for (const r of p.rows) byId.set(r.id, r);
    offset += MINE_PAGE;
    if (p.rows.length === 0 || offset >= total) return { rows: [...byId.values()], total, cut: false, read: offset };
  }
  return { rows: [...byId.values()], total, cut: offset < total, read: offset };
}
