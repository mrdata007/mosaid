import { sales } from './sales.js';
import { purchasing } from './purchasing.js';
import { accounting } from './accounting.js';
import { inventory } from './inventory.js';
import { projects } from './projects.js';
import { tenders } from './tenders.js';
import { documents } from './documents.js';
import { instruments } from './instruments.js';

export const lists = new Map(
  Object.entries({ ...sales, ...purchasing, ...accounting, ...inventory, ...projects, ...tenders, ...documents, ...instruments }),
);

/**
 * Lists whose op answers a plain array, not a paged { rows, total }: they are read once with their own
 * input (no limit / offset) and are not in the executor's EXPORT_PAGED_OPS. Each keeps its op's own gate.
 */
export const ARRAY_LISTS: ReadonlySet<string> = new Set(['instruments.list', 'bank_deposits.list', 'issued.list']);
