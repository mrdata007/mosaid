import { sales } from './sales.js';
import { purchasing } from './purchasing.js';
import { accounting } from './accounting.js';
import { inventory } from './inventory.js';
import { projects } from './projects.js';
import { tenders } from './tenders.js';
import { documents } from './documents.js';

export const lists = new Map(
  Object.entries({ ...sales, ...purchasing, ...accounting, ...inventory, ...projects, ...tenders, ...documents }),
);
