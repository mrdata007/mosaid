// Full Drive restore (api/src/cli/drive-restore.ts, deploy A11) without a database: a backup folder
// is built here in the export format (backup.ts), then restored into an empty FILES_DIR.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { restoreAll } from '../src/cli/drive-restore.js';
import type { Manifest } from '../src/files/backup.js';
import { backupKey, encryptStream, newDataKey, parseMasterKey, wrapKey, type MasterKey } from '../src/files/crypto.js';

async function seal(plain: Buffer, key: Buffer, id: string): Promise<Buffer> {
  const parts: Buffer[] = [];
  async function* one() {
    yield plain;
  }
  for await (const p of encryptStream(one(), key, id)) parts.push(p);
  return Buffer.concat(parts);
}
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A backup folder with one Drive file (aesgcm-v1) and one photo (backup-v1) of one company. */
async function makeBackup(master: MasterKey) {
  const out = mkdtempSync(join(tmpdir(), 'erp-restore-src-'));
  dirs.push(out);
  const companyId = randomUUID();
  const keyId = randomUUID();
  const dk = newDataKey();
  const driveId = randomUUID();
  const photoId = randomUUID();
  const drivePlain = Buffer.from('date;montant\n2026-01-02;1200,50\n');
  const photoPlain = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jpeg body')]);
  const driveSealed = await seal(drivePlain, dk, driveId);
  mkdirSync(join(out, 'files', companyId), { recursive: true });
  writeFileSync(join(out, 'files', companyId, driveId), driveSealed);
  writeFileSync(join(out, 'files', companyId, photoId), await seal(photoPlain, backupKey(master, companyId), photoId));
  const manifest: Manifest = {
    version: 1,
    createdAt: new Date().toISOString(),
    masterKeyId: master.id,
    keys: [{ id: keyId, companyId, wrappedKey: wrapKey(master, companyId, keyId, dk), retiredAt: null }],
    files: [
      { id: driveId, companyId, kind: 'drive', mime: 'text/plain', bytes: drivePlain.length, sha256: sha(drivePlain), format: 'aesgcm-v1', keyId },
      { id: photoId, companyId, kind: 'photo', mime: 'image/jpeg', bytes: photoPlain.length, sha256: sha(photoPlain), format: 'backup-v1', keyId: null },
    ],
    missing: [],
  };
  writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest));
  return { out, companyId, driveId, photoId, driveSealed, photoPlain };
}

const freshDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'erp-restore-dst-'));
  dirs.push(d);
  return d;
};

describe('drive restore (all files)', () => {
  const master = parseMasterKey(randomBytes(32).toString('base64'), 'k1')!;

  it('puts Drive ciphertext back as is and photos back as plain bytes; second run touches nothing', async () => {
    const b = await makeBackup(master);
    const dst = freshDir();
    const r = await restoreAll(b.out, dst, master);
    expect([r.files, r.restored, r.present, r.missingAtBackup]).toEqual([2, 2, 0, 0]);
    expect(r.checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(readFileSync(join(dst, b.companyId, b.driveId)).equals(b.driveSealed)).toBe(true);
    expect(readFileSync(join(dst, b.companyId, b.photoId)).equals(b.photoPlain)).toBe(true);
    const again = await restoreAll(b.out, dst, master);
    expect([again.restored, again.present]).toEqual([0, 2]);
    expect(again.checksum).toBe(r.checksum);
  });

  it('replaces a later ciphertext and leaves the destination untouched if another archived blob is damaged', async () => {
    const b = await makeBackup(master);
    const dst = freshDir();
    const destinationDrive = join(dst, b.companyId, b.driveId);
    const destinationPhoto = join(dst, b.companyId, b.photoId);
    await restoreAll(b.out, dst, master);
    const laterCiphertext = await seal(Buffer.from('later encrypted version'), newDataKey(), b.driveId);
    const laterPhoto = Buffer.from('later photo');
    writeFileSync(destinationDrive, laterCiphertext);
    writeFileSync(destinationPhoto, laterPhoto);

    const archivedPhoto = join(b.out, 'files', b.companyId, b.photoId);
    const good = readFileSync(archivedPhoto);
    writeFileSync(archivedPhoto, Buffer.from('invalid archive'));
    await expect(restoreAll(b.out, dst, master)).rejects.toThrow();
    expect(readFileSync(destinationDrive)).toEqual(laterCiphertext);
    expect(readFileSync(destinationPhoto)).toEqual(laterPhoto);

    writeFileSync(archivedPhoto, good);
    expect(await restoreAll(b.out, dst, master)).toMatchObject({ restored: 2, present: 0 });
    expect(readFileSync(destinationDrive)).toEqual(b.driveSealed);
    expect(readFileSync(destinationPhoto)).toEqual(b.photoPlain);
  });

  it('a wrong master key stops before anything is written', async () => {
    const b = await makeBackup(master);
    const dst = freshDir();
    const wrong = parseMasterKey(randomBytes(32).toString('base64'), 'k1')!;
    await expect(restoreAll(b.out, dst, wrong)).rejects.toThrow('key_unwrap_failed');
    expect(existsSync(join(dst, b.companyId, b.driveId))).toBe(false);
  });

  it('a damaged copy is refused', async () => {
    const b = await makeBackup(master);
    const p = join(b.out, 'files', b.companyId, b.photoId);
    const bytes = readFileSync(p);
    bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1;
    writeFileSync(p, bytes);
    await expect(restoreAll(b.out, freshDir(), master)).rejects.toThrow('decrypt_failed');
  });

  it('a manifest with a bad id is refused', async () => {
    const b = await makeBackup(master);
    const m = JSON.parse(readFileSync(join(b.out, 'manifest.json'), 'utf8')) as Manifest;
    m.files[0]!.companyId = '../etc';
    writeFileSync(join(b.out, 'manifest.json'), JSON.stringify(m));
    await expect(restoreAll(b.out, freshDir(), master)).rejects.toThrow('bad_manifest');
  });
});
