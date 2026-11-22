import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { DashboardState } from '@erp/contract';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

let db: TestDb;
let pool: ReturnType<typeof poolFor>;
let server: ReturnType<typeof buildServer>;
let a: SeededCompany;
let b: SeededCompany;
const logs: string[] = [];
beforeAll(async () => {
  db = await createTestDb();
  a = await seedCompany(db,'Test tableaux A');
  b = await seedCompany(db,'Test tableaux B');
  pool = poolFor(db);
  const session = (c: SeededCompany, role: 'owner' | 'ventes' | 'finance') => ({
    userId:c.userIds[role], companyId:c.companyId, deviceId:c.deviceId, pinVerifiedAt:null,
  });
  await db.asAdmin(q => q('INSERT INTO memberships(company_id,user_id,role_id) VALUES ($1,$2,$3)',
    [b.companyId,a.userIds.ventes,b.roleIds.ventes]));
  server = buildServer({
    db:pool, config:testConfig({logLevel:'info'}),
    logStream:new Writable({write(chunk,_encoding,done) { logs.push(String(chunk)); done(); }}),
    sessions:fakeSessions({ ventes:session(a,'ventes'), finance:session(a,'finance'), owner:session(a,'owner'),
      otherCompany:{...session(a,'ventes'),companyId:b.companyId,deviceId:b.deviceId}, otherOwner:session(b,'owner') }),
  });
  await server.ready();
});
afterAll(async () => { await server?.close(); await pool?.end(); await db?.db.close(); });

const call = (token: string, action: string, body = {}, event = randomUUID()) =>
  server.inject({method:'POST',url:'/v1/op/dashboards.'+action,headers:bearer(token),payload:{clientEventId:event,...body}});
const state = async (token: string, action: string, body = {}, event = randomUUID()) => {
  const res = await call(token,action,body,event);
  expect(res.statusCode, res.body).toBe(200);
  return DashboardState.parse(res.json().data);
};

it('uses personal ownership before stale-version checks, keeps live figures out, and never asks for a PIN',async () => {
  expect((await call('none','list')).statusCode).toBe(401);
  const marker = 'Private-A-22';
  const home = (await state('ventes','list')).activeId;
  const {activeId:id} = await state('ventes','create',{name:marker,icon:'cash'});
  const event = randomUUID();
  const edits = [{op:'add',tile:'cash',size:'w',after:null}];
  await state('ventes','save_layout',{id,version:1,edits},event);
  const stale = await call('ventes','reset',{id,version:1});
  expect(stale.statusCode).toBe(409);
  expect(stale.json()).toEqual({code:'conflict',version:2,layout:[{tile:'cash',size:'w'}]});
  expect((await state('ventes','save_layout',{id,version:1,edits},event)).dashboards[1]?.version).toBe(2);
  for (const token of ['finance','owner','otherCompany','otherOwner']) {
    expect((await state(token,'list')).dashboards.map(d => d.name)).toEqual(['Accueil']);
    for (const [action,body] of Object.entries({select:{id},rename:{id,name:'X',icon:null},delete:{id},
      reset:{id,version:1},save_layout:{id,version:1,edits:[]},reorder:{ids:[id]}})) {
      const res = await call(token,action,body);
      expect([res.statusCode,res.json()]).toEqual([404,{code:'not_found'}]);
    }
  }
  const invalid = await call('ventes','save_layout',{id,version:2,edits:[{...edits[0],data:marker}]});
  expect([invalid.statusCode,invalid.json()]).toEqual([400,{code:'invalid_input'}]);
  await state('ventes','rename',{id,name:'Nouvelle',icon:null});
  await state('ventes','select',{id:home});
  await state('ventes','reorder',{ids:[id,home]});
  await state('ventes','reset',{id,version:2});
  const after = await state('ventes','delete',{id});
  expect(after.dashboards.map(d => d.id)).toEqual([home]);
  const last = await call('ventes','delete',{id:home});
  expect([last.statusCode,last.json()]).toEqual([409,{code:'last_dashboard'}]);
  expect(logs.join('')).not.toContain(marker);
  expect(logs.join('')).not.toContain('"layout"');
});

it('denies a blocked company before bootstrap and leaves no event receipt',async () => {
  await db.asAdmin(q => q("UPDATE companies SET plan_state='locked' WHERE id=$1",[b.companyId]));
  const event = randomUUID();
  const res = await call('otherOwner','list',{},event);
  expect([res.statusCode,res.json()]).toEqual([403,{code:'account_blocked'}]);
  expect(await db.asAdmin(q => q('SELECT result_id FROM client_events WHERE client_event_id=$1',[event]))).toEqual([]);
});
