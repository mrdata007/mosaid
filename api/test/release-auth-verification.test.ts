// Release-bar API flow tests: PIN, FACE LOGIN & CHECKER VERIFICATION
// Covers workflow catalogue gaps for:
//   - Checker verification queue end-to-end: company legal -> customer -> first official invoice numbering (FA-YYYY-0001),
//     non-owner self-check refusal, owner self-check flagged
//   - Optional face photo (placeholder:face) + shared-phone face login exclusion checks (owner/admin)
// Synthetic Moroccan test values only.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PHOTO_PLACEHOLDER_FACE } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { makePinHasher } from '../src/auth/pin.js';
import type { DbPool } from '../src/db.js';
import { parseMasterKey } from '../src/files/crypto.js';
import { buildServer } from '../src/server.js';
import { countingHasher, enrolAndLogin, ownerPhone, PEPPER, post, type Phone } from './auth-helpers.js';
import { bearer, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let co: SeededCompany;
let pool: DbPool;
let dir: string;
let app: ReturnType<typeof buildServer>;
let ownerP: Phone;
const pins = countingHasher(makePinHasher(PEPPER, { cost: 1024 }));
const PLACEHOLDER_JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('test face bytes')]);

async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

async function loginRole(role: Role, pin: string): Promise<Phone> {
  const enrol = await post(app, '/v1/auth/enrolments', { forUserId: co.userIds[role], isShop: false, label: `phone-${role}` }, ownerP.token);
  expect(enrol.status).toBe(200);
  return enrolAndLogin(app, String(enrol.body.code), pin);
}

beforeAll(async () => {
  t = await createTestDb();
  co = await seedCompany(t, 'Atelier Vérification (test workshop)');
  await t.asUser({ userId: co.userIds.owner, companyId: co.companyId, deviceId: co.deviceId }, (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  dir = mkdtempSync(join(tmpdir(), 'erp-rel-auth-'));
  pool = poolFor(t, 4);
  app = buildServer({
    db: pool,
    config: testConfig({ pinPepper: PEPPER, filesDir: dir, filesMasterKey: parseMasterKey(randomBytes(32).toString('base64'), 't1')! }),
    pins,
  });
  await app.ready();
  ownerP = await ownerPhone(t, app, co.companyId, co.userIds.owner, '483920');
}, 300_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('release-auth-verification: verification queue, self-check refusal, first invoice numbering, optional face photo', () => {
  it('Checker queue gates company legal -> customer -> first official invoice (FA-YYYY-0001) and refuses non-owner self-check', async () => {
    const ownerTok = ownerP.token!;
    const ventesP = await loginRole('ventes', '583921');
    const checkerP = await loginRole('checker', '583922');
    const adminP = await loginRole('admin', '583923');

    // Give admin text.check too so we can prove non-owner self-check refusal even when holding text.check
    await data('roles.set_permissions', ownerTok, {
      roleId: co.roleIds.admin,
      codes: [...(await data<string[]>('me.permissions', adminP.token!)), 'text.check'],
    });

    // 1. Owner fills company legal details -> Checker approves -> invoicing goes live
    await data('company.set_legal_details', ownerTok, {
      legalName: 'Atelier Vérification SARL',
      legalForm: 'SARL',
      capitalCentimes: 10_000_000,
      ice: '000000000000101',
      taxId: '0000101',
      tradeRegister: '10101',
      tradeRegisterCity: 'Casablanca',
      professionalTax: '10101010',
      cnssNumber: '1010101',
      address: '10 rue fictive du Marché',
      city: 'Casablanca',
    });
    const waitingLegal = await data<{ id: string; subjectType: string }[]>('checks.waiting', checkerP.token!);
    const legalCheck = waitingLegal.find((w) => w.subjectType === 'company_legal')!;
    expect(legalCheck).toBeTruthy();
    await data('checks.decide', checkerP.token!, { checkId: legalCheck.id, approve: true });
    await data('company.set_invoicing_live', ownerTok, { on: true });

    // 2. Admin (non-owner holding text.check) creates a customer and tries to self-approve -> REFUSED (403/409)
    const { id: custId } = await data<{ id: string }>('customers.create', adminP.token!, {
      name: 'Client Vérifié',
      legal: { legalName: 'Client Vérifié SARL', ice: '000000000000202', address: '20 rue fictive', city: 'Rabat', paymentTermsDays: 30 },
    });
    const custCheck = (await data<{ id: string; subjectType: string; subjectId: string }[]>('checks.waiting', checkerP.token!)).find(
      (w) => w.subjectType === 'customer' && w.subjectId === custId,
    )!;
    const selfRefused = await op('checks.decide', adminP.token!, { checkId: custCheck.id, approve: true });
    expect(selfRefused).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });

    // Checker approves the customer check
    await data('checks.decide', checkerP.token!, { checkId: custCheck.id, approve: true });

    // 3. Ventes creates first invoice -> posting refused with 409 check_required -> Admin (holding text.check, not author) CAN approve -> FA-YYYY-0001
    const { id: invId } = await data<{ id: string }>('invoices.create', ventesP.token!, {
      clientEventId: randomUUID(),
      customerId: custId,
      lines: [{ description: 'Prestation initiale', qty: 1, unitPriceCentimes: 50000, vatRateBp: 2000 }],
    });
    expect(await op('invoices.post', ventesP.token!, { invoiceId: invId })).toMatchObject({ status: 409, body: { code: 'check_required' } });
    const { checkId: invCheck } = await data<{ checkId: string }>('invoices.request_check', ventesP.token!, { invoiceId: invId });
    await data('checks.decide', adminP.token!, { checkId: invCheck, approve: true });
    const posted = await data<{ number: number }>('invoices.post', ventesP.token!, { invoiceId: invId });
    expect(posted.number).toBe(1);
    const got = await data<{ displayNumber: string; status: string }>('invoices.get', ventesP.token!, { invoiceId: invId });
    expect(got.status).toBe('posted');
    expect(got.displayNumber).toMatch(/^FA-\d{4}-0001$/);

    // 4. Owner self-approval is permitted and flagged selfApproved = true in checks history
    const { id: ownCust } = await data<{ id: string }>('customers.create', ownerTok, { name: 'Client Direction' });
    const ownCheck = (await data<{ id: string; subjectId: string }[]>('checks.waiting', ownerTok)).find((w) => w.subjectId === ownCust)!;
    await data('checks.decide', ownerTok, { checkId: ownCheck.id, approve: true });
    const hist = await data<{ rows: { id: string; selfApproved: boolean }[] }>('checks.page', ownerTok, { status: 'decided', search: 'Client Direction' });
    expect(hist.rows[0]).toMatchObject({ id: ownCheck.id, selfApproved: true });
  });

  it('employee photo is optional, worker PIN login works without a photo, and owner and admin stay off shared tiles', async () => {
    const ownerTok = ownerP.token!;
    // Create worker with placeholder face photo (optional real photo)
    const { id: empId } = await data<{ id: string }>('workers.save', ownerTok, {
      id: null,
      displayName: 'Ouvrier Sans Photo',
      workerKind: 'journalier',
      facePhotoPath: PHOTO_PLACEHOLDER_FACE,
    });
    const list = await data<{ id: string; photoMissing?: boolean }[]>('workers.list', ownerTok);
    expect(list.find((w) => w.id === empId)).toMatchObject({ id: empId, photoMissing: true });

    await t.asAdmin((q) => q('UPDATE users SET face_photo_path = $2 WHERE id = $1', [co.userIds.worker, PHOTO_PLACEHOLDER_FACE]));
    const worker = await loginRole('worker', '683924');
    expect((await op('me.permissions', worker.token!)).status).toBe(200);

    // Upload synthetic face files for the three login accounts. Only the worker should have a shared tile.
    const uploadFace = async (userId: string) => {
      const faceId = randomUUID();
      const up = await app.inject({
        method: 'POST',
        url: `/v1/files?id=${faceId}&kind=face`,
        headers: { ...bearer(ownerTok), 'content-type': 'application/octet-stream' },
        payload: PLACEHOLDER_JPG,
      });
      expect(up.statusCode).toBe(200);
      await t.asAdmin((q) => q('UPDATE users SET face_photo_path = $2 WHERE id = $1', [userId, `file:${faceId}`]));
    };
    await uploadFace(co.userIds.worker);
    await uploadFace(co.userIds.owner);
    await uploadFace(co.userIds.admin);

    const shopUserId = (
      await t.asAdmin(async (q) => {
        const u = await q<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('Tablette Test', true) RETURNING id::text AS id`);
        await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [co.companyId, u[0]!.id, co.roleIds.worker]);
        return u[0]!.id;
      })
    );
    const shopEnrol = await post(app, '/v1/auth/enrolments', { forUserId: shopUserId, isShop: true, label: 'Tablette Test' }, ownerTok);
    expect(shopEnrol.status).toBe(200);
    const webEnrol = await app.inject({
      method: 'POST',
      url: '/v1/web/enrol',
      headers: { origin: 'https://app.test.ma', 'x-mosaid-web': '1' },
      payload: { code: shopEnrol.body.code },
    });
    expect(webEnrol.statusCode).toBe(200);
    const cookie = (Array.isArray(webEnrol.headers['set-cookie']) ? webEnrol.headers['set-cookie'] : [String(webEnrol.headers['set-cookie'])])
      .map((c) => c.split(';')[0]!)
      .join('; ');

    const facesRes = await app.inject({
      method: 'GET',
      url: '/v1/web/shared/faces',
      headers: { origin: 'https://app.test.ma', 'x-mosaid-web': '1', cookie },
    });
    expect(facesRes.statusCode).toBe(200);
    const tileIds = (facesRes.json() as { faces: { userId: string }[] }).faces.map((f) => f.userId);
    expect(tileIds).toContain(co.userIds.worker);
    expect(tileIds).not.toContain(co.userIds.owner);
    expect(tileIds).not.toContain(co.userIds.admin);
  });
});
