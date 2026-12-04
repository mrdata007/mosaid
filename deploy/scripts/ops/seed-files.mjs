// Local test / drill helper ONLY (deploy/scripts/localtest.sh): puts real files into a DEMO company
// through the real API, as its owner, so the backup and the restore drill have files of both kinds:
//   one catalog photo (stored plain, backup-v1 in the copy) and one Drive document (aesgcm-v1).
//   node /srv/deploy/seed-files.mjs <enrol code from seed-demo> [api base, default http://api:8080]
//   node /srv/deploy/seed-files.mjs --next-version (DRILL_TOKEN and DRILL_DOCUMENT_ID from the first run)
// Prints one line of JSON with the document, file and hash (the token is a 12-hour
// session of the invented demo owner; never run this against a real company).
import { createHash, randomBytes, randomUUID } from 'node:crypto';

const [code, base = 'http://api:8080'] = process.argv.slice(2);
if (!code) {
  console.error('usage: seed-files.mjs <enrol code> [api base]');
  process.exit(1);
}

async function call(path, { body, token, raw, method = 'POST' } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (raw) headers['content-type'] = 'application/octet-stream';
  else if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${path}`, { method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
  const buf = Buffer.from(await res.arrayBuffer());
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${buf.toString('utf8').slice(0, 200)}`);
  return buf;
}
const json = async (path, opts) => JSON.parse((await call(path, opts)).toString('utf8'));
const op = async (name, token, input) => (await json(`/v1/op/${name}`, { token, body: input })).data;

let token, photoId, documentId;
if (code === '--next-version') {
  token = process.env.DRILL_TOKEN;
  documentId = process.env.DRILL_DOCUMENT_ID;
  if (!token || !documentId) throw new Error('missing test session or document');
} else {
  const deviceSecret = randomBytes(32).toString('base64url');
  const pin = '482916';
  await json('/v1/auth/enrol', { body: { code, deviceSecret } });
  await json('/v1/auth/pin', { body: { deviceSecret, pin } });
  ({ token } = await json('/v1/auth/login', { body: { deviceSecret, pin } }));

  photoId = randomUUID();
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('demo catalog photo (restore drill)')]);
  await json(`/v1/files?kind=catalog&id=${photoId}`, { token, raw: jpeg });
}
const driveFileId = randomUUID();
const csv = Buffer.from(`date;montant;note\n2026-11-18;1200,50;essai de restauration ${randomUUID()}\n`);
await json(`/v1/files?kind=drive&id=${driveFileId}`, { token, raw: csv });
if (documentId) {
  const version = await op('drive_documents.new_version', token, { clientEventId: randomUUID(), documentId, fileId: driveFileId });
  if (version.versionNo !== 2) throw new Error('expected the second document version');
} else {
  const folder = await op('drive_folders.save', token, { clientEventId: randomUUID(), name: 'Essai restauration' });
  const document = await op('drive_documents.create', token, { clientEventId: randomUUID(), folderId: folder.id, name: 'Essai restauration.csv', fileId: driveFileId });
  documentId = document.id;
}

const back = await call(`/v1/files/${driveFileId}`, { token, method: 'GET' });
if (!back.equals(csv)) throw new Error('drive file read back differs');
const driveSha256 = createHash('sha256').update(csv).digest('hex');
console.log(JSON.stringify({ token, photoId, documentId, driveFileId, driveSha256 }));
