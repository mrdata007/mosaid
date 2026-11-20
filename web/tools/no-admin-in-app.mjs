// The wall between the two web entries (plan D4): the customer bundle (dist/) holds no admin code, and the
// admin bundle (dist-admin/) holds none of the customer API's calls. Reads every built text file.
//
//   node tools/no-admin-in-app.mjs [distDir]              the app: no /admin/v1, no X-Mosaid-Admin, no staff cookie
//   node tools/no-admin-in-app.mjs --admin [distAdminDir]  the admin: no /v1/op/, no /v1/web/
// Exit 1 on a hit (or a missing / empty folder: a check that read nothing proves nothing).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Strings that only admin code holds (route prefix, header, cookie). Case-insensitive. */
export const ADMIN_MARKERS = ['/admin/v1', 'x-mosaid-admin', '__Host-mo_adm'];
/** Customer API calls the admin bundle must never make. */
export const APP_MARKERS = ['/v1/op/', '/v1/web/'];

const TEXT = /\.(js|mjs|css|html|json|map|txt|svg)$/i;

function files(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : TEXT.test(n) ? [p] : [];
  });
}

/** { scanned, hits: [{ file, marker }] } */
export function scan(dir, markers) {
  if (!existsSync(dir)) return { scanned: 0, hits: [] };
  const list = files(dir);
  const hits = [];
  for (const f of list) {
    const code = readFileSync(f, 'utf8').toLowerCase();
    for (const m of markers) if (code.includes(m.toLowerCase())) hits.push({ file: relative(dir, f).split(sep).join('/'), marker: m });
  }
  return { scanned: list.length, hits };
}

export function main(argv) {
  const here = dirname(fileURLToPath(import.meta.url));
  const admin = argv[0] === '--admin';
  const rest = admin ? argv.slice(1) : argv;
  const dir = resolve(rest[0] ?? join(here, '..', admin ? 'dist-admin' : 'dist'));
  const { scanned, hits } = scan(dir, admin ? APP_MARKERS : ADMIN_MARKERS);
  if (scanned === 0) {
    console.error(`no-admin-in-app: nothing built in ${dir} (run the build first)`);
    return 1;
  }
  if (hits.length > 0) {
    for (const h of hits) console.error(`no-admin-in-app: ${h.file} holds "${h.marker}"`);
    return 1;
  }
  console.log(`no-admin-in-app: ${scanned} files in ${dir}, no ${admin ? 'customer API' : 'admin'} string`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
