// W5-7 Build isolation gate: asserts that the standalone Customer Portal bundle (dist-portal/)
// contains ZERO internal Mosaid routes, internal op names, admin routes, internal cookies, or payment strings.
//
//   node tools/no-internal-in-portal.mjs [distPortalDir]
// Exit 1 on any hit or if the directory is missing / empty.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Internal routes, ops, cookies, headers, and forbidden payment strings that must NEVER appear in dist-portal/. */
export const FORBIDDEN_IN_PORTAL = [
  '/v1/op/',
  '/v1/web/',
  '/v1/auth/',
  '/admin/v1',
  '/a/ventes',
  '/a/achats',
  '/a/comptabilite',
  '/a/paie',
  '/a/parametres',
  '/a/documents',
  '/a/marches',
  '__host-mo_sess',
  '__host-mo_dev',
  '__host-mo_adm',
  'x-mosaid-web',
  'x-mosaid-admin',
  'company.set_customer_portal',
  'portal.contacts_invite',
  'portal.contacts_revoke',
  'portal.share_document',
  'invoices.get',
  'customers.get',
  'payer maintenant',
  'pay now',
  'cmi.co.ma',
];

const TEXT = /\.(js|mjs|css|html|json|map|txt|svg)$/i;

function collectFiles(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? collectFiles(p) : TEXT.test(n) ? [p] : [];
  });
}

/** { scanned, hits: [{ file, marker }] } */
export function scanPortalBundle(dir, markers = FORBIDDEN_IN_PORTAL) {
  if (!existsSync(dir)) return { scanned: 0, hits: [] };
  const list = collectFiles(dir);
  const hits = [];
  for (const f of list) {
    const code = readFileSync(f, 'utf8').toLowerCase();
    for (const m of markers) {
      if (code.includes(m.toLowerCase())) {
        hits.push({ file: relative(dir, f).split(sep).join('/'), marker: m });
      }
    }
  }
  return { scanned: list.length, hits };
}

export function main(argv) {
  const here = dirname(fileURLToPath(import.meta.url));
  const dir = resolve(argv[0] ?? join(here, '..', 'dist-portal'));
  const { scanned, hits } = scanPortalBundle(dir);
  if (scanned === 0) {
    console.error(`no-internal-in-portal: nothing built in ${dir} (run build:portal first)`);
    return 1;
  }
  if (hits.length > 0) {
    for (const h of hits) console.error(`no-internal-in-portal: ${h.file} holds forbidden string "${h.marker}"`);
    return 1;
  }
  console.log(`no-internal-in-portal: ${scanned} files in ${dir}, zero internal routes/ops/payment markers`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
