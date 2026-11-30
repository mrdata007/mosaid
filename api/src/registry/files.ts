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

/** The PDF the server just rendered for a document the caller may read (any member, even read-only): kind document, PDF only. */
export const filesRegisterRendered = defineOp({
  name: 'files.register_rendered',
  input: z.strictObject({
    id: z.uuid(),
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

/** The company's data key for a face upload (any active member); inserts the server's candidate when none. */
export const filesFaceKey = defineOp({
  name: 'files.face_key',
  input: z.strictObject({ candidateId: z.uuid(), candidateWrapped: z.string() }),
  output: z.strictObject({ keyId: z.uuid(), wrappedKey: z.string(), companyId: z.uuid() }),
  shop: true,
});

/** One encrypted face photo (any active member). */
export const filesRegisterFace = defineOp({
  name: 'files.register_face',
  input: z.strictObject({
    id: z.uuid(),
    mime: z.string(),
    bytes: z.number().int(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    keyId: z.uuid(),
  }),
  output: z.strictObject({ id: z.uuid(), companyId: z.uuid() }),
  shop: true,
});

/** The wrapped key of an encrypted face photo the caller may see (else not_found). */
export const filesOpenFace = defineOp({
  name: 'files.open_face',
  input: z.strictObject({ id: z.uuid() }),
  output: z.strictObject({ keyId: z.uuid(), wrappedKey: z.string() }),
  shop: true,
});

export const FILES_INTERNAL_ENTRIES = [
  registerOp(filesRegister, {
    sql: `SELECT app.register_file($1::uuid, $2::text, $3::text, $4::integer, $5::text)::text AS id,
                 app.current_company_id()::text AS company_id`,
    params: (i) => [i.id, i.kind, i.mime, i.bytes, i.sha256],
    guard: 'member',
    map: (rows) => ({ id: str(rows[0]?.id), companyId: str(rows[0]?.company_id) }),
  }),
  registerOp(filesRegisterRendered, {
    sql: `SELECT app.register_rendered_pdf($1::uuid, $2::integer, $3::text)::text AS id,
                 app.current_company_id()::text AS company_id`,
    params: (i) => [i.id, i.bytes, i.sha256],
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
  registerOp(filesFaceKey, {
    sql: `SELECT * FROM app.face_upload_key($1, $2)`,
    params: (i) => [i.candidateId, i.candidateWrapped],
    guard: 'member',
    map: (rows) => ({ keyId: str(rows[0]?.key_id), wrappedKey: str(rows[0]?.wrapped_key), companyId: str(rows[0]?.company_id) }),
  }),
  registerOp(filesRegisterFace, {
    sql: `SELECT app.register_face_file($1::uuid, $2::text, $3::integer, $4::text, $5::uuid)::text AS id,
                 app.current_company_id()::text AS company_id`,
    params: (i) => [i.id, i.mime, i.bytes, i.sha256, i.keyId],
    guard: 'member',
    map: (rows) => ({ id: str(rows[0]?.id), companyId: str(rows[0]?.company_id) }),
  }),
  registerOp(filesOpenFace, {
    sql: `SELECT * FROM app.face_open_file($1)`,
    params: (i) => [i.id],
    guard: 'member',
    map: (rows) => ({ keyId: str(rows[0]?.key_id), wrappedKey: str(rows[0]?.wrapped_key) }),
  }),
];
