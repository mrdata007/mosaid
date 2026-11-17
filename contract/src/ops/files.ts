// Photos (Plan 4 Task 5, D6). Not an /v1/op operation: files travel as raw bytes.
//   POST /v1/files?id=<uuid>&kind=<kind>   body = the file (JPEG / PNG / WebP; PDF for kind document),
//                                          at most 5 MB; the type is read from the bytes, never trusted
//                                          from the client. Same id + same bytes again = 200 (retry-safe).
//   GET  /v1/files/:id                     the file, if the caller may see it (else 404).
// The phone makes the id (a v4 uuid) before upload, so an offline retry never makes a second file.
// A photo column then holds `file:<id>`.
import { z } from 'zod';

export const FILE_KINDS = ['catalog', 'material', 'document'] as const;
export const FileKind = z.enum(FILE_KINDS);
export const FILE_MAX_BYTES = 5 * 1024 * 1024;

export const FileUploadQuery = z.strictObject({ id: z.uuid(), kind: FileKind });
export const FileUploadAnswer = z.strictObject({
  id: z.uuid(),
  mime: z.enum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),
  bytes: z.number().int(),
});
export const FileParams = z.strictObject({ id: z.uuid() });

/** The value a photo column holds for an uploaded file. */
export const filePath = (id: string): string => `file:${id}`;
