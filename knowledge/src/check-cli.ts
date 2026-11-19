import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { loadPack, PackError } from './load.js';
import { SECTOR_CODES } from './schema.js';

const root = fileURLToPath(new URL('..', import.meta.url));
let failed = false;

for (const sector of SECTOR_CODES) {
  const dir = join(root, sector);
  if (!existsSync(join(dir, 'pack.yaml'))) continue;
  try {
    const p = loadPack(dir);
    console.log(`OK ${p.sector} v${p.version} (${p.doc_types.length} doc types)`);
  } catch (e) {
    failed = true;
    if (e instanceof PackError) console.error(`FAIL ${e.file} | ${e.entry} | ${e.problem}`);
    else throw e;
  }
}
process.exit(failed ? 1 : 0);
