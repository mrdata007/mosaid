import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, expect, it } from 'vitest';
import { seedCompany, seedPartners, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let db: TestDb;
let a: SeededCompany;
let b: SeededCompany;
const account = randomUUID();
const owner = (c: SeededCompany) => ({ companyId: c.companyId, userId: c.userIds.owner });
const rows = [
  ['2026-11-01', 'REM FICTIF', '6000000', '18000000'],
  ['2026-11-02', 'CHQ 4471', '-4000000', '14000000'],
  ['2026-11-03', 'FRAIS', '-15000', '13985000'],
  ['2026-11-04', 'VIR Exemplefictif', '5000000', '18985000'],
  ['2026-11-05', 'VIR 0000 1111 2222 3333 4444 5555', '-1250000', '17735000'],
];
const stage = (c: SeededCompany, event: string, closing: string, lines = rows) =>
  db.asUser(owner(c), q => q<{ id: string }>('SELECT app.bank_statement_grid_once($1,$2,$3,$4,$5,$6,$7) AS id',
    [event, account, '2026-11-01', '2026-11-30', '12000000', closing, JSON.stringify(lines)]));
beforeAll(async () => {
  db = await createTestDb();
  a = await seedCompany(db, 'Société fictive A');
  b = await seedCompany(db, 'Société fictive B');
  const key = randomUUID();
  await db.asAdmin(async q => {
    await q("INSERT INTO company_file_keys(id,company_id,wrapped_key) VALUES ($1,$2,$3)", [key,a.companyId,'test:' + Buffer.alloc(60,65).toString('base64')]);
    await q("INSERT INTO bank_accounts(company_id,id,label,bank_name,rib_key_id,rib_enc,rib_last4) VALUES ($1,$2,'Test','Fictif',$3,$4,'0000')",
      [a.companyId,account,key,Buffer.concat([Buffer.from('MSDRV1\0\0'),Buffer.alloc(56)])]);
    await q("INSERT INTO employees(company_id,display_name,face_photo_path,hourly_cost_centimes) VALUES ($1,'Exemplefictif','test',0)",[a.companyId]);
  });
});
afterAll(async () => { await db?.db.close(); });

it('refuses foreign accounts and a caller without bank.import', async () => {
  await expect(stage(b, randomUUID(), '17735000')).rejects.toThrow('not_found');
  await expect(db.asUser({companyId:a.companyId,userId:a.userIds.worker}, q =>
    q('SELECT app.bank_statement_grid_once($1,$2,$3,$4,0,0,$5)', [randomUUID(),account,'2026-11-01','2026-11-30','[]']))).rejects.toThrow('forbidden_role');
});
it('balances, replays, rejects overlapping lines and masks private labels in reads and audit', async () => {
  const e = randomUUID();
  const saved = await stage(a,e,'17735000');
  expect(await stage(a,e,'17735000')).toEqual(saved);
  await expect(stage(a,e,'17753000')).rejects.toThrow('invalid_event');
  await expect(stage(a,randomUUID(),'17735000')).rejects.toThrow('duplicate_document');
  const id = saved[0]!.id;
  const read = (c: SeededCompany) => db.asUser(owner(c), q => q<{label:string}>('SELECT * FROM app.bank_lines($1)', [id]));
  expect((await read(a)).map(r=>r.label)).toEqual(['REM FICTIF','CHQ 4471','FRAIS','Virement — masqué','Virement — masqué']);
  expect(await read(b)).toEqual([]);
  expect(await db.asUser(owner(a),q=>q('SELECT status FROM app.bank_statements_list() WHERE id=$1',[id]))).toEqual([{status:'balanced'}]);
  await expect(db.asUser(owner(a),q=>q('SELECT label FROM bank_statement_lines'))).rejects.toMatchObject({code:'42501'});
  const audit = await db.asUser(owner(a),q=>q("SELECT new_row->>'label' AS label FROM audit_log WHERE table_name='bank_statement_lines'"));
  expect(audit).toHaveLength(5);
  expect(audit.every(row=>row.label==='[masqué]')).toBe(true);
});
it('retains a failed statement with an exact closing discrepancy', async () => {
  const modified = rows.map(([d,l,v,s])=>[d!,l! + ' BIS',v!,s!]);
  const saved = await stage(a,randomUUID(),'17753000',modified);
  const result = await db.asUser(owner(a),q=>q('SELECT status, checks FROM app.bank_statements_list() WHERE id=$1',[saved[0]!.id]));
  expect(result[0]).toMatchObject({status:'needs_check',checks:expect.arrayContaining([{issue:'closing',gap:'18000'}])});
});

it('suggests both exact payments, excludes partial amounts and foreign ids, and writes no matches', async () => {
  const { customer } = await seedPartners(db,a);
  const candidates: string[] = [];
  for (const amount of [6000000,6000000,5999999]) {
    const [p] = await db.asUser(owner(a), q => q<{id:string}>(
      "SELECT app.record_customer_payment($1,'transfer',$2,'2026-11-01') AS id", [customer,amount]));
    if (amount===6000000) candidates.push(p!.id);
  }
  const [line] = await db.asUser(owner(a), q => q<{id:string}>(`
    SELECT l.id FROM app.bank_statements_list() s, LATERAL app.bank_lines(s.id) l
    WHERE s.status='balanced' AND l.line_no=1`));
  const suggest = (c: SeededCompany) => db.asUser(owner(c), q =>
    q<{target_id:string}>('SELECT target_id FROM app.bank_proposals($1)', [line!.id]));
  expect((await suggest(a)).map(r=>r.target_id).sort()).toEqual(candidates.sort());
  expect(await suggest(b)).toEqual([]);
  expect(await db.asAdmin(q=>q('SELECT count(*)::int AS n FROM bank_matches'))).toEqual([{n:0}]);
});
