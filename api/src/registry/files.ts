// Files (Task 5): internal ops used only by the /v1/files routes (never reachable through /v1/op).
import { defineOp, FileKind, z } from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { int, str } from '../rows.js';

export const filesRegister = defineOp({
  name: 'files.register',
  input: z.strictObject({
    id: z.uuid(),
    kind: FileKind,
    mime: z.string(),
    bytes: z.number().int(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  output: z.strictObject({ id: z.uuid(), companyId: z.uuid() }),
  shop: true,
});

/** The file row as the caller may see it (RLS); null = not visible (or not there). */
export const filesGet = defineOp({
  name: 'files.get',
  input: z.strictObject({ id: z.uuid() }),
  output: z
    .strictObject({ id: z.uuid(), companyId: z.uuid(), kind: z.string(), mime: z.string(), bytes: z.number().int(), sha256: z.string(), enc: z.string() })
    .nullable(),
  shop: true,
});

/**
 * 0198: true when the file is the caller's company's silhouette ("photo à prendre"; face_placeholders is under
 * the company wall). The face routes then write its bytes once (api/src/files/silhouette.ts).
 */
export const filesFacePlaceholder = defineOp({
  name: 'files.face_placeholder',
  input: z.strictObject({ id: z.uuid() }),
  output: z.boolean(),
});

export const FILES_INTERNAL_ENTRIES = [
  registerOp(filesRegister, {
    sql: `SELECT app.register_file($1::uuid, $2::text, $3::text, $4::integer, $5::text)::text AS id,
                 app.current_company_id()::text AS company_id`,
    params: (i) => [i.id, i.kind, i.mime, i.bytes, i.sha256],
    guard: 'member',
    map: (rows) => ({ id: str(rows[0]?.id), companyId: str(rows[0]?.company_id) }),
  }),
  registerOp(filesGet, {
    sql: `SELECT f.id::text AS id, f.company_id::text AS company_id, f.kind, f.mime, f.bytes, f.sha256, f.enc FROM public.files f WHERE f.id = $1::uuid`,
    params: (i) => [i.id],
    guard: 'member',
    map: (rows) => {
      const r = rows[0];
      return r
        ? { id: str(r.id), companyId: str(r.company_id), kind: str(r.kind), mime: str(r.mime), bytes: int(r.bytes), sha256: str(r.sha256), enc: str(r.enc) }
        : null;
    },
  }),
  registerOp(filesFacePlaceholder, {
    sql: `SELECT EXISTS (SELECT 1 FROM public.face_placeholders ph WHERE ph.file_id = $1::uuid) AS v`,
    params: (i) => [i.id],
    guard: 'member',
    map: (rows) => rows[0]?.v === true,
  }),
];
