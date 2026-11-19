// Shared shop / site device (0155): the face tiles, and the face login (tap your face, type your PIN).
// The device cookie alone opens nothing but this: a browser that is not the company's shop device
// (unknown, revoked, personal) gets no tile and no photo.
// Faces: auth.face_tiles (who is on the device), then, AS the device's shop account (read-only
// transaction, the context the executor would set for its session), only the faces
// app._face_file_visible (0113) lets it read. So the one face rule of 0113 decides what is shown.
// Login: the same order as pinLogin (routes.ts): the database COUNTS the attempt first
// (auth.begin_face_login), the API compares, then reports (auth.finish_face_login). Unknown person,
// person not on this device, locked person and wrong PIN all answer the same 401 invalid_login after
// the same scrypt work.
import { FileParams } from '@erp/contract';
import type { FastifyInstance } from 'fastify';
import type { DbConn, DbPool } from '../db.js';
import type { FileStore } from '../files/store.js';
import { cookieValue, type WebCookies } from '../http.js';
import { inTransaction, setUserContext } from '../executor.js';
import type { PinHasher } from './pin.js';
import type { Refusal } from './routes.js';
import { newToken, sha256hex } from './session.js';

export interface FaceTileRow {
  userId: string;
  displayName: string;
  faceFileId: string;
}

/** Inside a fresh transaction: the tiles this shared device may show, or null (not a shared device). */
async function tilesIn(conn: DbConn, secret: string): Promise<{ companyId: string; tiles: FaceTileRow[] } | null> {
  const hash = sha256hex(secret);
  await conn.query('SET TRANSACTION READ ONLY');
  await conn.query('SET LOCAL ROLE app_auth');
  const dev = await conn.query<{ shop_user_id: string; company_id: string; device_id: string }>(
    'SELECT shop_user_id::text AS shop_user_id, company_id::text AS company_id, device_id::text AS device_id FROM auth.shared_device($1)',
    [hash],
  );
  const d = dev[0];
  if (!d) return null;
  const rows = await conn.query<{ user_id: string; display_name: string; face_file_id: string }>(
    'SELECT user_id::text AS user_id, display_name, face_file_id::text AS face_file_id FROM auth.face_tiles($1)',
    [hash],
  );
  if (rows.length === 0) return { companyId: d.company_id, tiles: [] };
  // As the shop account: the 0113 rule (app._face_file_visible) has the last word on every face.
  await setUserContext(conn, { userId: d.shop_user_id, companyId: d.company_id, deviceId: d.device_id, pinVerifiedAt: null, isShop: true });
  const visible = await conn.query<{ id: string }>('SELECT x::text AS id FROM unnest($1::uuid[]) x WHERE app._face_file_visible(x)', [
    rows.map((r) => r.face_file_id),
  ]);
  const ok = new Set(visible.map((v) => v.id));
  return {
    companyId: d.company_id,
    tiles: rows.filter((r) => ok.has(r.face_file_id)).map((r) => ({ userId: r.user_id, displayName: r.display_name, faceFileId: r.face_file_id })),
  };
}

export function sharedTiles(pool: DbPool, secret: string): Promise<{ companyId: string; tiles: FaceTileRow[] } | null> {
  return inTransaction(pool, (conn) => tilesIn(conn, secret));
}

/** The photo row of one tile of this device (kind face, read as the shop account), or null. One file only. */
export function sharedFacePhoto(pool: DbPool, secret: string, fileId: string): Promise<{ companyId: string; mime: string; bytes: number } | null> {
  return inTransaction(pool, async (conn) => {
    const hash = sha256hex(secret);
    await conn.query('SET TRANSACTION READ ONLY');
    await conn.query('SET LOCAL ROLE app_auth');
    const dev = await conn.query<{ shop_user_id: string; company_id: string; device_id: string }>(
      'SELECT shop_user_id::text AS shop_user_id, company_id::text AS company_id, device_id::text AS device_id FROM auth.shared_device($1)',
      [hash],
    );
    const d = dev[0];
    if (!d) return null;
    const on = await conn.query<{ ok: boolean }>('SELECT auth.face_on_device($1, $2::uuid) AS ok', [hash, fileId]);
    if (on[0]?.ok !== true) return null;
    // As the shop account: the 0113 rule (in _face_file_visible and RLS files_select) has the last word.
    await setUserContext(conn, { userId: d.shop_user_id, companyId: d.company_id, deviceId: d.device_id, pinVerifiedAt: null, isShop: true });
    const rows = await conn.query<{ mime: string; bytes: number }>(
      `SELECT f.mime, f.bytes FROM public.files f WHERE f.id = $1::uuid AND f.kind = 'face' AND f.enc = 'none' AND app._face_file_visible(f.id)`,
      [fileId],
    );
    const r = rows[0];
    return r ? { companyId: d.company_id, mime: r.mime, bytes: Number(r.bytes) } : null;
  });
}

function authTx<T>(pool: DbPool, fn: (conn: DbConn) => Promise<T>): Promise<T> {
  return inTransaction(pool, async (conn) => {
    await conn.query('SET LOCAL ROLE app_auth');
    return fn(conn);
  });
}

/** Shared device secret + chosen person + PIN -> a new 30-minute session token, or a refusal. */
export async function faceLogin(deps: { pool: DbPool; pins: PinHasher }, deviceSecret: string, userId: string, pin: string): Promise<{ token: string } | Refusal> {
  const { pool, pins } = deps;
  const secretHash = sha256hex(deviceSecret);
  // 1. Count the attempt (committed before any comparison).
  const rows = await authTx(pool, (c) =>
    c.query<{ pin_hash: string; pin_salt: string; locked: boolean }>('SELECT pin_hash, pin_salt, locked FROM auth.begin_face_login($1, $2::uuid)', [
      secretHash,
      userId,
    ]),
  );
  const r = rows[0];
  if (!r || r.locked) {
    await pins.dummy();
    return { status: 401, code: 'invalid_login' };
  }
  // 2. Compare. 3. Report; a session only when the database accepts.
  const ok = await pins.verify(pin, r.pin_hash, r.pin_salt);
  const token = newToken();
  const done = await authTx(pool, (c) =>
    c.query<{ id: string | null }>('SELECT auth.finish_face_login($1, $2::uuid, $3, $4)::text AS id', [secretHash, userId, ok, sha256hex(token)]),
  );
  if (!ok || !done[0]?.id) return { status: 401, code: 'invalid_login' };
  return { token };
}

/**
 * GET /v1/shared-faces/:id — a face tile's photo on the shared device. The device cookie alone (nobody is
 * signed in yet), so it lives in its own scope, outside the file routes (which need a session). Only a
 * face on that device's tiles, read as its shop account (0113 rule). Not under /v1/web/ so a plain
 * <img> loads it; the web guard still refuses other sites and foreign Origins. Never cached.
 */
export function registerSharedFaceRoutes(app: FastifyInstance, deps: { pool: DbPool; files: FileStore; cookies: WebCookies; readIpMax: number }): void {
  // A tile screen loads one photo per person (up to 300): three times the per-IP read limit.
  app.get('/v1/shared-faces/:id', { config: { rateLimit: { max: deps.readIpMax * 3, timeWindow: 60_000 } } }, async (req, reply) => {
    // Same as every answer of the file routes: nothing served here can run in our origin.
    reply.header('content-security-policy', "sandbox; default-src 'none'").header('x-content-type-options', 'nosniff');
    const secret = cookieValue(req, deps.cookies.device);
    if (!secret) return reply.code(401).send({ code: 'no_device' });
    const p = FileParams.safeParse(req.params);
    if (!p.success) return reply.code(400).send({ code: 'invalid_input' });
    const row = await sharedFacePhoto(deps.pool, secret, p.data.id);
    if (!row) return reply.code(404).send({ code: 'not_found' });
    const stream = await deps.files.get(row.companyId, p.data.id);
    if (!stream) return reply.code(404).send({ code: 'not_found' });
    return reply
      .header('content-type', row.mime)
      .header('content-length', String(row.bytes))
      .header('cache-control', 'private, no-store')
      .header('vary', 'Cookie')
      .header('cross-origin-resource-policy', 'same-origin')
      .send(stream);
  });
}
