import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedCatalog, seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { buildServer } from '../src/server.js';
import type { DbPool } from '../src/db.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

const fixture = (name: string) => readFileSync(new URL('./marches/fixtures/' + name, import.meta.url));
const upload = '/api/v1/pmmp/ingest-pv?refConsultation=979488&orgAcronyme=q1s';
const market = '?category=travaux&orgAcronyme=q1s&regionCode=MA-06&estimateHt=105000';
const ctx = (c: SeededCompany, role: keyof SeededCompany['userIds'] = 'owner') => ({
  companyId: c.companyId,
  userId: c.userIds[role],
  deviceId: c.deviceId,
});
let app: ReturnType<typeof buildServer>, db: TestDb, pool: DbPool, a: SeededCompany, b: SeededCompany;
const calibrationDir = mkdtempSync(join(tmpdir(), 'mosaid-test-labels-'));
beforeAll(async () => {
  db = await createTestDb();
  a = await seedCompany(db, 'PV A');
  b = await seedCompany(db, 'PV B');
  vi.stubEnv('MARCHES_CALIBRATION_DIR', calibrationDir);
  writeFileSync(
    join(calibrationDir, a.companyId + '.json'),
    JSON.stringify([
      [0.15, false],
      [0.58, false],
      [0.9, true],
      [0.99, true],
    ]),
  );
  const cat = await seedCatalog(db, a.companyId);
  await db.asAdmin(async (q) => {
    await q("UPDATE companies SET cost_basis='ht',prices_include_vat=false WHERE id=$1", [a.companyId]);
    await q("UPDATE units SET code='barre de 6m' WHERE id=$1", [cat.piece]);
    await q("UPDATE units SET code='ml' WHERE id=$1", [cat.box]);
    await q("UPDATE items SET name='Tube PVC PN16 DN110' WHERE id=$1", [cat.wood]);
    await q("UPDATE items SET name='Câble 4x16mm²',base_unit_id=$2 WHERE id=$1", [cat.screw, cat.box]);
  });
  await db.asUser(ctx(a), async (q) => {
    await q("SELECT app.post_stock_movement($1,$2,NULL,'receipt',10,60000,'test',NULL)", [cat.wood, cat.warehouse]);
    await q("SELECT app.post_stock_movement($1,$2,NULL,'receipt',10,15000,'test',NULL)", [cat.screw, cat.warehouse]);
  });
  pool = poolFor(db);
  app = buildServer({
    db: pool,
    config: testConfig(),
    sessions: fakeSessions({ a: ctx(a), b: ctx(b), sales: ctx(a, 'ventes') }),
  });
  await app.ready();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  rmSync(calibrationDir, { recursive: true, force: true });
  await app?.close();
  await pool?.end();
  await db?.db.close();
});

it('ingests, audits, isolates tenants, refreshes priors and prices a real multi-page PDF from live stock', async () => {
  const body = fixture('extrait.html');
  const ingest = (raw: Buffer) =>
    app.inject({ method: 'POST', url: upload, headers: { ...bearer('a'), 'content-type': 'text/html' }, payload: raw });
  const saved = await ingest(body);
  expect(saved.statusCode, saved.body).toBe(200);
  expect(saved.json().lots[0].audit).toMatchObject({
    referenceHtCentimes: '10100000',
    divergenceFlag: true,
    theoreticalWinners: ['Entreprise A'],
    preferenceComparisonHtCentimes: '8330000',
  });
  expect(saved.json().priors).toMatchObject({
    expectedCompetitorsLambda: 4,
    outOfBounds: 1,
    observedFinancialBids: 3,
    financialAdmissionRate: 0.5,
  });
  expect(saved.json().priors.compRatioMean).toBeCloseTo(97 / 105);
  expect((await ingest(body)).json().archiveId).toBe(saved.json().archiveId);
  const jsonReplay = await app.inject({
    method: 'POST',
    url: '/api/v1/pmmp/ingest-pv',
    headers: bearer('a'),
    payload: { orgAcronyme: 'q1s', refConsultation: '979488', html: body.toString() },
  });
  expect(jsonReplay.json().archiveId).toBe(saved.json().archiveId);
  const get = (token: string) => app.inject({ method: 'GET', url: '/api/v1/pmmp/priors' + market, headers: bearer(token) });
  expect((await get('a')).json()).toEqual(saved.json().priors);
  expect((await get('b')).json().available).toBe(false);
  const cost = await app.inject({
    method: 'POST',
    url: '/api/v1/tenders/auto-cost-cps' + market + '&vatRateBp=2000',
    headers: { ...bearer('a'), 'content-type': 'application/pdf' },
    payload: fixture('bordereau.pdf'),
  });
  expect(cost.statusCode, cost.body).toBe(200);
  const pkg = cost.json();
  expect(pkg.status, JSON.stringify(pkg.issues)).toBe('ready_for_review');
  expect(pkg.priors).toEqual(saved.json().priors);
  expect(pkg.lines.map((l: { cmupUnitHtCentimes: string }) => l.cmupUnitHtCentimes)).toEqual(['1000', '1500']);
  expect(pkg.lines[1].sources[0].page).toBe(2);
  expect(pkg.compliance.prixUnitairesPrincipaux).toEqual(['2']);
  const sum = pkg.optimization.lines.reduce(
    (s: bigint, l: { quantity: string; unitPriceHtCentimes: string }) =>
      s + BigInt(l.quantity.split('.')[0]!) * BigInt(l.unitPriceHtCentimes),
    0n,
  );
  expect(sum.toString()).toBe(pkg.optimization.bidHtCentimes);
  const op = async (name: string, payload: object) => {
    const response = await app.inject({ method: 'POST', url: '/v1/op/' + name, headers: bearer('a'), payload });
    expect(response.statusCode, response.body).toBe(200);
    return response.json().data;
  };
  const tender = await op('tenders.create', {
    clientEventId: randomUUID(),
    reference: 'AO test PV',
    buyerName: 'Commune Exemple',
    object: 'Canalisations',
    nature: 'travaux',
  });
  expect(await op('tender_lines.import', { tenderId: tender.id, lines: pkg.bordereauLines })).toEqual({ added: 2 });
  const [total] = await db.asUser(ctx(a), (q) =>
    q<{ ht: string }>('SELECT sum(ht_centimes)::text AS ht FROM tender_price_lines WHERE tender_id=$1', [tender.id]),
  );
  expect(total?.ht).toBe(pkg.optimization.bidHtCentimes);
  const mismatch = await app.inject({
    method: 'POST',
    url: '/v1/op/tender_lines.import',
    headers: bearer('a'),
    payload: { tenderId: tender.id, lines: pkg.bordereauLines.map((line: object) => ({ ...line, priceBasis: 'TTC' })) },
  });
  expect(mismatch.statusCode).toBe(400);
  const revision = Buffer.from(body.toString().replace('98 000,00 DH', '97 500,00 DH'));
  expect((await ingest(revision)).json().archiveId).not.toBe(saved.json().archiveId);
  await ingest(body);
  expect((await get('a')).json().compRatioMean).toBeCloseTo(96.75 / 105);
  const archived = await db.asAdmin((q) =>
    q<{ n: number }>('SELECT count(*)::int AS n FROM tender_pv_archives WHERE company_id=$1', [a.companyId]),
  );
  expect(archived[0]!.n).toBe(2);
  const parsed = saved.json();
  await db.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_notice_importer');
    await q('SELECT app.import_tender_pv($1,$2,$3)', [JSON.stringify(parsed.meta), body, JSON.stringify(parsed.lots)]);
  });
  expect((await get('b')).json().compRatioMean).toBeCloseTo(97 / 105);
  expect((await get('a')).json().compRatioMean).toBeCloseTo(96.75 / 105);
});

it('checks identity, costs permissions and the construction pack before parsing the document', async () => {
  const req = { method: 'POST' as const, url: '/api/v1/tenders/auto-cost-cps' + market, payload: 'junk' };
  expect((await app.inject({ ...req, headers: { 'content-type': 'application/pdf' } })).statusCode).toBe(401);
  expect((await app.inject({ ...req, headers: { ...bearer('sales'), 'content-type': 'application/pdf' } })).statusCode).toBe(
    403,
  );
  await db.asAdmin((q) => q('UPDATE companies SET construction_pack=false WHERE id=$1', [b.companyId]));
  for (const path of [upload, req.url]) {
    const res = await app.inject({ ...req, url: path, headers: { ...bearer('b'), 'content-type': 'application/pdf' } });
    expect(res.json()).toEqual({ code: 'pack_off' });
  }
  expect((await app.inject({ method: 'GET', url: '/api/v1/pmmp/priors' + market, headers: bearer('b') })).json()).toEqual({
    code: 'pack_off',
  });
});

it('prices a stockless, uncalibrated company using inline, CSV and Excel costs and independently reconciles its RAS simulation', async () => {
  const { writeXlsx } = await import('../src/imports/xlsx-write.js');
  await db.asAdmin(q => q('UPDATE companies SET construction_pack=true WHERE id=$1',[b.companyId]));
  const noStock=await db.asAdmin(q=>q<{n:number}>('SELECT count(*)::int AS n FROM stock_movements WHERE company_id=$1',[b.companyId]));
  expect(noStock[0]?.n).toBe(0);
  const pdf=fixture('bordereau.pdf').toString('base64');
  const costs=[{lotNo:1,priceNo:'1',unit:'ml',unitCostHt:'10,00'}, {lotNo:1,priceNo:'2',unit:'ml',unitCostHt:'15,00'}];
  const scenario={expectedCompetitorsLambda:2, compRatioMean:.96,compRatioStd:.02};
  const data=[['Lot','N° Prix','Unité','Coût unitaire HT'],['1','1','ml','10,00'],['1','2','ml','15,00']];
  const submit=(payload:object)=>app.inject({method:'POST',url:'/v1/tenders/auto-cost-cps?category=fournitures&estimateHt=105000&rasShareBp=7500&vatRateBp=2000',headers:bearer('b'),payload:{pdf,...payload}});
  const empty=await submit({costs});
  expect(empty.json().issues).toContainEqual({reason:'insufficient_history'});
  vi.stubEnv('MARCHES_VECTOR_MODEL_ID','optional-index-absent');
  try {
    for (const input of [{costs}, {quote:Buffer.from(data.map(row=>row.join(';')).join('\n')).toString('base64')},
      {quote:writeXlsx([{name:'Devis',rows:data}]).toString('base64')}]) {
      const response=await submit({...input,scenario});
      expect(response.statusCode,response.body).toBe(200);
      const value=response.json();
      expect(value.optimization?.costHtCentimes,JSON.stringify(value.issues)).toBe('6000000');
      expect(value.priors.source).toBe('user_scenario');
      expect(value.lines.every((l:{itemId:string|null;cmupUnitHtCentimes:string|null})=>l.itemId===null && l.cmupUnitHtCentimes===null)).toBe(true);
      expect(value.rasSimulation.account).toEqual({code:'34553',source:'provisional',verify:true});
      expect(BigInt(value.rasSimulation.netReceivableCentimes)).toBe(BigInt(value.optimization.bidHtCentimes)+BigInt(value.rasSimulation.vatCentimes)-BigInt(value.rasSimulation.withheldCentimes));
    }
    const mismatch=await submit({costs:[{...costs[0],unit:'kg'},costs[1]],scenario});
    expect(mismatch.json().optimization).toBeNull();
    expect((await submit({costs:[costs[0],costs[0]],scenario})).statusCode).toBe(422);
  } finally { vi.stubEnv('MARCHES_VECTOR_MODEL_ID',''); }
});
