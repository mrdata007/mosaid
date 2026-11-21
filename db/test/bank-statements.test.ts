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
  const audit = await db.asUser(owner(a),q=>q<{label:string}>("SELECT new_row->>'label' AS label FROM audit_log WHERE table_name='bank_statement_lines'"));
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

it('links a partial transfer and two payments to one line, then undoes one link by event',async()=>{
  const [l]=await db.asUser(owner(a),q=>q<{id:string}>(`SELECT l.id FROM app.bank_statements_list() s,LATERAL app.bank_lines(s.id) l
    WHERE s.status='balanced' AND l.line_no=1`));
  const payments=await db.asAdmin(q=>q<{id:string}>('SELECT id FROM payments WHERE company_id=$1 AND amount_centimes=6000000 ORDER BY id',[a.companyId]));
  const allocations=payments.map((p,i)=>({kind:'payment',id:p.id,amount:i===0?'2500000':'3500000',action:'link'}));
  const e=randomUUID();
  const confirm=(c:SeededCompany,event:string,items:unknown)=>db.asUser(owner(c),q=>q(
    'SELECT app.bank_confirm_once($1,$2,$3) AS id',[event,l!.id,JSON.stringify(items)]));
  await expect(confirm(b,randomUUID(),allocations)).rejects.toThrow('not_found');
  const saved=await confirm(a,e,allocations);
  expect(await confirm(a,e,allocations)).toEqual(saved);
  await expect(confirm(a,e,allocations.slice(0,1))).rejects.toThrow('invalid_event');
  await expect(confirm(a,randomUUID(),allocations)).rejects.toThrow('invalid_amount');
  const matched=await db.asAdmin(q=>q<{id:string}>('SELECT id FROM bank_matches WHERE line_id=$1',[l!.id]));
  expect(matched).toHaveLength(2);
  const undo=randomUUID();
  for(let i=0;i<2;i++) await db.asUser(owner(a),q=>q('SELECT app.bank_undo_once($1,$2)',[undo,matched[0]!.id]));
  expect(await db.asAdmin(q=>q('SELECT count(*)::int AS n FROM bank_matches WHERE line_id=$1 AND undone_at IS NULL',[l!.id]))).toEqual([{n:1}]);
});

it('clears a two-cheque slip only on explicit confirmation, then bounces one cheque on the bank date',async()=>{
  const {customer}=await seedPartners(db,b);
  const ctx=owner(b);
  const id=randomUUID();
  const k=randomUUID();
  await db.asAdmin(async q=>{
    await q('INSERT INTO company_file_keys(id,company_id,wrapped_key) VALUES ($1,$2,$3)',[k,b.companyId,'test:'+Buffer.alloc(60).toString('base64')]);
    await q("INSERT INTO bank_accounts(company_id,id,label,bank_name,rib_key_id,rib_enc,rib_last4) VALUES ($1,$2,'Test','Fictif',$3,$4,'0000')",
      [b.companyId,id,k,Buffer.concat([Buffer.from('MSDRV1\0\0'),Buffer.alloc(56)])]);
  });
  const one=async(sql:string,args:unknown[]) => (await db.asUser(ctx,q=>q<{id:string}>(sql,args)))[0]!.id;
  const checks:string[]=[];
  for(const [no,value] of [['FICTIF1',2500000],['FICTIF2',3500000]]) {
    checks.push(await one("SELECT app.record_customer_payment($1,'cheque',$2,'2025-03-01',$3) AS id",
      [customer,value,JSON.stringify({number:no,bank_name:'Banque fictive',drawer_name:'Client fictif'})]));
  }
  const slip=await one('SELECT app.save_bank_deposit($1) AS id',[JSON.stringify({payment_ids:checks})]);
  await one("SELECT app.bank_deposit_done_once($1,$2,'2025-03-02') AS id",[randomUUID(),slip]);
  const statement=await one("SELECT app.bank_statement_grid_once($1,$2,'2025-03-01','2025-03-31',0,3500000,$3) AS id",
    [randomUUID(),id,JSON.stringify([['2025-03-03','REM TEST','6000000',null],['2025-03-04','REJET FICTIF1','-2500000',null]])]);
  const [depositLine,bounceLine]=await db.asUser(ctx,q=>q<{id:string}>('SELECT id FROM app.bank_lines($1)',[statement]));
  const proposed=await db.asUser(ctx,q=>q('SELECT target_id FROM app.bank_proposals($1)',[depositLine!.id]));
  expect(proposed).toEqual([{target_id:slip}]);
  const statuses=()=>db.asAdmin(q=>q<{status:string;day:string}>("SELECT status,status_changed_on::text AS day FROM payments WHERE id=ANY($1::uuid[]) ORDER BY instrument_number",[checks]));
  expect((await statuses()).map(p=>p.status)).toEqual(['deposited','deposited']);
  const event=randomUUID();
  const args=[event,depositLine!.id,JSON.stringify([{kind:'deposit',id:slip,amount:'6000000',action:'clear'}])];
  const sql='SELECT app.bank_confirm_once($1,$2,$3) AS id';
  if(db.url){
    const {openPg}=await import('../src/db.js');
    const connections=await Promise.all([openPg(db.url),openPg(db.url)]);
    try {
      await Promise.all(connections.map(async conn=>{
        await conn.exec('BEGIN'); await conn.exec('SET LOCAL ROLE app_user');
        await conn.query("SELECT set_config('app.company_id',$1,true),set_config('app.user_id',$2,true)",[ctx.companyId,ctx.userId]);
      }));
      const results=await Promise.all(connections.map(async conn=>{
        const result=await conn.query(sql,args);
        await conn.exec('COMMIT');
        return result;
      }));
      expect(results).toEqual([[{id:depositLine!.id}],[{id:depositLine!.id}]]);
    } finally { await Promise.all(connections.map(conn=>conn.close())); }
  }else{
    await one(sql,args); await one(sql,args);
  }
  expect(await statuses()).toEqual([{status:'cleared',day:'2025-03-03'},{status:'cleared',day:'2025-03-03'}]);
  await one(sql,[randomUUID(),bounceLine!.id,JSON.stringify([{kind:'payment',id:checks[0],amount:'2500000',action:'bounce'}])]);
  expect(await statuses()).toEqual([{status:'bounced',day:'2025-03-04'},{status:'cleared',day:'2025-03-03'}]);
  expect(await db.asAdmin(q=>q('SELECT count(*)::int AS n FROM bank_matches WHERE company_id=$1',[b.companyId]))).toEqual([{n:3}]);
});

it('rejects a confirm on a needs_check statement and expands bank.view into both payment read permissions',async()=>{
  const [failed]=await db.asUser(owner(a),q=>q<{id:string}>(`SELECT l.id FROM app.bank_statements_list() s,
    LATERAL app.bank_lines(s.id) l WHERE s.status='needs_check' LIMIT 1`));
  expect(await db.asUser(owner(a),q=>q('SELECT * FROM app.bank_line_choices($1)',[failed!.id]))).toEqual([]);
  await expect(db.asUser(owner(a),q=>q('SELECT app.bank_confirm_once($1,$2,$3)',[randomUUID(),failed!.id,
    JSON.stringify([{kind:'payment',id:randomUUID(),amount:'1',action:'link'}])]))).rejects.toThrow('invalid_transition');
  const roles=await db.asUser(owner(a),async q=>{
    const [r]=await q<{id:string}>("SELECT app.create_role('Lecteur fictif',NULL,false) AS id");
    await q("SELECT app.set_role_permissions($1,ARRAY['bank.view'])",[r!.id]);
    return q<{permission_code:string}>('SELECT permission_code FROM role_permissions WHERE role_id=$1',[r!.id]);
  });
  expect(roles.map(r=>r.permission_code)).toEqual(expect.arrayContaining(['bank.view','cash.view','payments.view','supplier_payments.view']));
});
