// 0198 "photo à prendre": the neutral grey silhouette given to an employee made without a face (Excel import,
// workers.save facePhotoPath 'placeholder:face'). A 96 x 96 8-bit greyscale PNG (background #E6E6E6, a head
// and shoulders in #A8A8A8), drawn once in code and kept here as bytes so its sha256 never depends on the
// zlib build. The database makes one files row per company (kind 'face', image/png, this size and sha256:
// app._face_placeholder_png, 0198); the bytes are stored like every face, <FILES_DIR>/<company_id>/<file_id>,
// written by the file route the first time that row is served (ensureSilhouette).
import { createHash } from 'node:crypto';
import type { FileStore } from './store.js';

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAAAAADH8yjkAAAAxElEQVR42u3XwQ2EMBBDUfdfya9s6+C40grYKPGEAJ4C/A6IjEef4lGAAAECBAjwToBCgO8UAPyOGYBOQd35jYK64xuJJQAYEDSU3yBoLP+/8AIAxoQA6wMwKOQbBMhrusRGq9/JD6gt9c1uQjetb9f198GMCydXZoAA1T9a7VvUvw4WWJk3r++0TTcA44Ic+WeCHPFnhEz5h4Jc+UfCVQC4BPny9wUZ83eFSwAwCrLm7whPBMAqzAfAKzwPALMQIMANgA22W9Di5GU6VwAAAABJRU5ErkJggg==';

export const SILHOUETTE_PNG: Buffer = Buffer.from(PNG_BASE64, 'base64');
export const SILHOUETTE_SHA256: string = createHash('sha256').update(SILHOUETTE_PNG).digest('hex');
export const SILHOUETTE_MIME = 'image/png';

/** The file row is the silhouette (same kind, type, size and content hash as the database's). */
export function isSilhouetteRow(row: { kind: string; mime: string; bytes: number; sha256: string }): boolean {
  return row.kind === 'face' && row.mime === SILHOUETTE_MIME && row.bytes === SILHOUETTE_PNG.length && row.sha256 === SILHOUETTE_SHA256;
}

/** Writes the silhouette's bytes under the company's file id when they are missing or not the silhouette
 * (an empty or partial file, e.g. a 0-byte marker), so the stored bytes always match the row (idempotent). */
export async function ensureSilhouette(store: FileStore, companyId: string, fileId: string): Promise<void> {
  const stream = await store.get(companyId, fileId);
  if (stream) {
    const parts: Buffer[] = [];
    for await (const chunk of stream) parts.push(Buffer.from(chunk as Uint8Array));
    if (Buffer.concat(parts).equals(SILHOUETTE_PNG)) return;
    await store.remove(companyId, fileId); // the store never overwrites: clear the wrong bytes first
  }
  await store.put(companyId, fileId, SILHOUETTE_PNG);
}
