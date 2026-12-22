import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, expect, it } from 'vitest';
import { seedCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let pool: ReturnType<typeof poolFor>;
let app: ReturnType<typeof buildServer>;
const accountId = randomUUID();
const event = randomUUID();
beforeAll(async () => {
  t = await createTestDb();
  const a = await seedCompany(t, 'API relevés fictifs A');
  const b = await seedCompany(t, 'API relevés fictifs B');
  const session = (company: typeof a, userId = company.userIds.owner) => ({ companyId: company.companyId, userId, deviceId: company.deviceId, pinVerifiedAt: new Date() });
  for (const [person, permission] of [['rh','bank.reconcile'],['office','cash.manage']] as const) {
    await t.asUser(session(a), async q => {
      const [role] = await q<{id:string}>('SELECT app.create_role($1,NULL,false) AS id', ['Test '+permission]);
      await q('SELECT app.set_role_permissions($1,$2::text[])', [role!.id,permission==='cash.manage' ? [permission,'bank.view'] : [permission]]);
      await q('SELECT app.set_member_role($1,$2)', [a.userIds[person],role!.id]);
    });
  }
  pool = poolFor(t);
  app = buildServer({ db: pool, config: testConfig(), sessions: fakeSessions({ a: session(a), b: session(b), stale: { ...session(a), pinVerifiedAt: null }, reconciler: session(a,a.userIds.rh), cashier: session(a,a.userIds.office), worker: session(a, a.userIds.worker) }) });
  const key = randomUUID();
  await t.asAdmin(async q => {
    await q('INSERT INTO company_file_keys(id,company_id,wrapped_key) VALUES ($1,$2,$3)', [key, a.companyId, 'test:' + Buffer.alloc(60).toString('base64')]);
    await q("INSERT INTO bank_accounts(company_id,id,label,bank_name,rib_key_id,rib_enc,rib_last4) VALUES ($1,$2,'Test','Fictif',$3,$4,'1111')",
      [a.companyId, accountId, key, Buffer.concat([Buffer.from('MSDRV1\0\0'), Buffer.alloc(56)])]);
  });
});
afterAll(async () => { await app?.close(); await pool?.end(); await t?.db.close(); });

const op = (name: string, token: string, payload: object) => app.inject({ method: 'POST', url: '/v1/op/' + name, headers: bearer(token), payload });
it('enforces tenant and importer permission and returns the original id on replay', async () => {
  const input = { accountId, clientEventId: event, start: '2026-11-01', end: '2026-11-30', opening: '0', closing: '125', rows: [['2026-11-01', 'Fictif', '125', '125']] };
  expect((await op('bank_statements.grid', 'worker', input)).statusCode).toBe(403);
  expect((await op('bank_statements.grid', 'b', input)).statusCode).toBe(404);
  const created = await op('bank_statements.grid', 'a', input);
  expect(created.statusCode).toBe(200);
  expect((await op('bank_statements.grid', 'a', input)).json()).toEqual(created.json());
  const statementId = created.json().data.id;
  expect((await op('bank_statements.lines', 'b', { statementId })).json().data).toEqual([]);
  const rows = (await op('bank_statements.lines', 'a', { statementId })).json().data;
  expect(rows).toMatchObject([{ amount: '125', label: 'Fictif' }]);
  expect((await op('bank_statements.proposals', 'worker', { lineId: rows[0].id })).statusCode).toBe(403);
});

it('confirm and undo need bank reconciliation rights, no PIN (2026-12-04 PIN reduction: daily matching)', async () => {
  const body = { clientEventId: randomUUID(), lineId: randomUUID(), items: [{ kind: 'payment', id: randomUUID(), amount: '100', action: 'clear' }] };
  for (const [name, input] of [['confirm', body], ['undo', { clientEventId: randomUUID(), matchId: randomUUID() }]] as const) {
    // a stale PIN reaches the op: an unknown line / match -> not_found, never pin_required
    expect((await op('bank_statements.' + name, 'stale', input)).json().code).toBe('not_found');
    for (const token of ['worker','reconciler','cashier']) {
      expect((await op('bank_statements.' + name, token, input)).json().code).toBe('forbidden_role');
    }
  }
});

it('does not expose any other tenant’s bank accounts, candidates or reconciliation history', async () => {
  for (const [name, payload] of [['proposals', { lineId: randomUUID() }], ['matches', { lineId: randomUUID() }], ['accounts', {}]] as const) {
    expect((await op('bank_statements.' + name, 'b', payload)).json().data).toEqual([]);
    expect((await op('bank_statements.' + name, 'worker', payload)).statusCode).toBe(403);
  }
});

it('rejects re-importing the same parsed workbook with a fresh event and leaves its five lines intact', async () => {
  const { readFile } = await import('node:fs/promises');
  const { readStatement } = await import('../src/bank/statement.js');
  const bytes = await readFile(new URL('./fixtures/bank/cih.xlsx', import.meta.url));
  const input = async () => ({
    accountId, clientEventId: randomUUID(), start: '2026-11-01', end: '2026-11-30', opening: '12000000', closing: '17735000',
    rows: (await readStatement(bytes)).map(l => [l.date, l.label, l.amount.toString(), l.balance?.toString() ?? null]),
  });
  const first = await op('bank_statements.grid', 'a', await input());
  expect(first.statusCode).toBe(200);
  const again = await op('bank_statements.grid', 'a', await input());
  expect([again.statusCode, again.json().code]).toEqual([409, 'duplicate_document']);
  const lines = await op('bank_statements.lines', 'a', { statementId: first.json().data.id });
  expect(lines.json().data).toHaveLength(5);
});

it('previews a CSV through the application and enforces the binary cap', async () => {
  const upload = (payload: Buffer, token = 'a') => app.inject({method:'POST', url:'/v1/bank/statements/preview',
    headers:{...bearer(token),'content-type':'application/octet-stream'},payload});
  const bytes = Buffer.from('Date;Libellé;Montant\n03/11/2026;Essai;-0,01');
  expect((await upload(bytes,'worker')).statusCode).toBe(403);
  expect((await upload(bytes)).json()).toMatchObject({fileSha256:expect.stringMatching(/^[a-f0-9]{64}$/),rows:[['2026-11-03','Essai','-1',null]]});
  const labels=['FR76ABCDEF12345','compte : 1234567890','RIB 12345678901','IBAN: 1234567890','FR76 ABCD E123 456', 'Compte n° 1234567890', 'REF-12345678901', 'AB12 CLIENT FACTURE', 'AB12 1234 5678 9'];
  const masked=await upload(Buffer.from('Date;Libellé;Montant\n'+labels.map(label=>'03/11/2026;'+label+';+1,00').join('\n')));
  expect(masked.json().rows.map((row:string[])=>row[1])).toEqual([...Array(6).fill('Virement — masqué'),...labels.slice(6)]);
  expect((await upload(Buffer.alloc(5*1024*1024+1))).statusCode).toBe(413);
});

it('saves a reviewed grid above 64 KiB, then refuses the uploaded file fingerprint even if the grid changes', async () => {
  const bytes = Buffer.from('Date;Libellé;Montant\n03/12/2026;Essai;-0,01');
  const preview = await app.inject({method:'POST',url:'/v1/bank/statements/preview',headers:{...bearer('a'),'content-type':'application/octet-stream'},payload:bytes});
  const {fileSha256,rows} = preview.json();
  const reviewed = Array.from({length:80},(_,i)=>[rows[0][0],String(i)+'x'.repeat(1000),'-1',null]);
  const input = {clientEventId:randomUUID(),accountId,start:'2026-12-01',end:'2026-12-31',opening:'125',closing:'45',fileSha256,rows:reviewed};
  expect((await op('bank_statements.grid','worker',input)).statusCode).toBe(403);
  const saved = await op('bank_statements.grid','a',input);
  expect(saved.statusCode).toBe(200);
  expect((await op('bank_statements.grid','a',input)).json()).toEqual(saved.json());
  const dup = await op('bank_statements.grid','a',{...input,clientEventId:randomUUID(),rows});
  expect(dup.json().code).toBe('duplicate_document');
});

it('allows a bank reader with cash.manage to release only a keyword flag and records a replay once', async () => {
  const statement = await op('bank_statements.grid','a',{accountId, clientEventId:randomUUID(),start:'2025-01-01',end:'2025-01-31',
    opening:'0',closing:'-12',rows:[['2025-01-05','frais de transport','-12',null]]});
  const rows=await op('bank_statements.lines','cashier',{statementId:statement.json().data.id});
  const [line]=rows.json().data;
  expect(line).toMatchObject({accountantReview:true,keywordFlag:true});
  const release={clientEventId:randomUUID(),lineId:line.id,flag:false};
  for (const token of ['reconciler','worker']) expect((await op('bank_statements.accountant',token,release)).statusCode).toBe(403);
  for(let n=0;n<2;n++) expect((await op('bank_statements.accountant','cashier',release)).statusCode).toBe(200);
  await op('bank_statements.accountant','a',{...release,clientEventId:randomUUID(),flag:true});
  expect((await op('bank_statements.accountant','cashier',{...release,clientEventId:randomUUID()})).statusCode).toBe(403);
});
