// Compare a pinned Drive manifest to COPY rows from the selected database archive.
import { readFile, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const reject = () => { throw new Error('manifest_dump_mismatch'); };

function omissions(manifest) {
  const omitted = new Map();
  for (const [ids, reason] of [[manifest.missingTest, 'test'], [manifest.missingPlaceholder, 'placeholder']]) {
    if (ids === undefined) continue;
    if (!Array.isArray(ids)) reject();
    for (const id of ids) {
      if (!UUID.test(id) || omitted.has(id)) reject();
      omitted.set(id, reason);
    }
  }
  return omitted;
}

async function verifyCopy(manifest) {
  if (manifest.version !== 1 || !Array.isArray(manifest.files) || !Array.isArray(manifest.keys)
    || manifest.missing?.length || manifest.mismatch?.length) reject();
  const omitted = omissions(manifest);
  const files = new Map(manifest.files.map((file) => [file.id, file]));
  const paths = [];
  for (const file of manifest.files) {
    if (!UUID.test(file.id) || !UUID.test(file.companyId) || omitted.has(file.id)
      || !SHA256.test(file.sha256) || (file.blobVersion !== undefined && !SHA256.test(file.blobVersion))
      || !['aesgcm-v1', 'backup-v1'].includes(file.format)) reject();
    const name = file.blobVersion === undefined ? file.id : file.id + '.' + file.blobVersion;
    paths.push(file.companyId + '/' + name);
  }
  const referencedKeys = new Set(manifest.files.filter((file) => file.format === 'aesgcm-v1').map((file) => file.keyId));
  const keys = new Map(manifest.keys.filter((key) => referencedKeys.has(key.id)).map((key) => [key.id, key]));
  if (files.size !== manifest.files.length || keys.size !== referencedKeys.size) reject();

  const seen = new Set();
  const verifiedOmissions = new Map();
  const testCompanies = new Set();
  const placeholders = new Map();
  let active;
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    if (!active) {
      // pg_dump uses COPY with a column list. Only these fixed columns in the named tables are read.
      const header = /^COPY (public\.files|public\.company_file_keys|public\.face_placeholders|app\.test_companies) \(([a-z_0-9, ]+)\) FROM stdin;$/.exec(line);
      if (!header) continue;
      const table = header[1];
      if (seen.has(table)) reject();
      seen.add(table);
      active = { table, columns: header[2].split(', ') };
      continue;
    }
    if (line === '\\.') {
      active = undefined;
      continue;
    }
    // Relevant values are UUID, decimal, hex or restricted text (kind, MIME, enc, wrapped key).
    // COPY escapes in other fields, e.g. a test-company note, stay within their tab-delimited cell.
    const cells = line.split('\t');
    if (cells.length !== active.columns.length) reject();
    const row = Object.fromEntries(active.columns.map((column, i) => [column, cells[i]]));
    switch (active.table) {
      case 'public.files': {
        if (omitted.has(row.id)) {
          if (verifiedOmissions.has(row.id)) reject();
          verifiedOmissions.set(row.id, row.company_id);
          break;
        }
        const file = files.get(row.id) ?? reject();
        const enc = row.enc ?? 'none';
        const keyId = row.key_id === '\\N' || row.key_id === undefined ? null : row.key_id;
        const expectedEnc = file.format === 'aesgcm-v1' ? 'aesgcm-v1' : 'none';
        if (row.company_id !== file.companyId || row.sha256 !== file.sha256 || row.bytes !== String(file.bytes)
          || row.kind !== file.kind || row.mime !== file.mime || enc !== expectedEnc || keyId !== file.keyId) reject();
        files.delete(file.id);
        break;
      }
      case 'public.company_file_keys': {
        const key = keys.get(row.id);
        if (key && (row.company_id !== key.companyId || row.wrapped_key !== key.wrappedKey)) reject();
        keys.delete(row.id);
        break;
      }
      case 'public.face_placeholders':
        placeholders.set(row.file_id, row.company_id);
        break;
      case 'app.test_companies':
        testCompanies.add(row.company_id);
        break;
    }
  }
  if (active || !seen.has('public.files') || files.size || keys.size) reject();
  for (const [id, reason] of omitted) {
    const company = verifiedOmissions.get(id);
    if (!company || (reason === 'test' ? !testCompanies.has(company) : placeholders.get(id) !== company)) reject();
  }
  return { paths, omitted: [...omitted.keys()] };
}

const writeList = (path, lines) => writeFile(path, lines.map((line) => line + '\n').join(''), { flag: 'wx' });

try {
  const manifest = JSON.parse(await readFile(process.argv[2], 'utf8'));
  const { paths, omitted } = await verifyCopy(manifest);
  await writeList(process.argv[3], paths);
  await writeList(process.argv[4], omitted);
  if (omitted.length) console.log('WARNING: ' + omitted.length + ' test or regenerable placeholder file(s) unavailable in this backup');
} catch {
  console.error('The selected database dump and Drive manifest do not match.');
  process.exitCode = 1;
}
