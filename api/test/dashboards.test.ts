import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { DashboardState } from '@erp/contract';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { runBatch } from '../src/executor.js';
import { REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

let db: TestDb;
let pool: ReturnType<typeof poolFor>;
let server: ReturnType<typeof buildServer>;
let sessions: ReturnType<typeof fakeSessions>;
let a: SeededCompany;
let b: SeededCompany;
const logs: string[] = [];
beforeAll(async () => {
  db = await createTestDb();
  a = await seedCompany(db,'Test tableaux A');
  b = await seedCompany(db,'Test tableaux B');
  pool = poolFor(db);
  const session = (c: SeededCompany, role: 'owner' | 'ventes' | 'finance' | 'achats') => ({
    userId:c.userIds[role], companyId:c.companyId, deviceId:c.deviceId, pinVerifiedAt:null,
  });
  await db.asAdmin(q => q('INSERT INTO memberships(company_id,user_id,role_id) VALUES ($1,$2,$3)',
    [b.companyId,a.userIds.ventes,b.roleIds.ventes]));
  sessions = fakeSessions({
    ventes:session(a,'ventes'), finance:session(a,'finance'), owner:session(a,'owner'),
    otherCompany:{...session(a,'ventes'),companyId:b.companyId,deviceId:b.deviceId}, otherOwner:session(b,'owner'),
    newMember:session(a,'achats'), blockedMember:session(b,'finance'),
  });
  server = buildServer({
    db:pool, config:testConfig({logLevel:'info'}),
    logStream:new Writable({write(chunk,_encoding,done) { logs.push(String(chunk)); done(); }}),
    sessions,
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

// Capture the actual rows, including versions/layout, selection and event IDs.
const personalRows = (companyId: string, userId: string) => db.asAdmin(async q => {
  const keys = [companyId,userId];
  return {
    boards: await q('SELECT * FROM user_dashboards WHERE company_id=$1 AND user_id=$2 ORDER BY id', keys),
    preferences: await q('SELECT * FROM user_dashboard_preferences WHERE company_id=$1 AND user_id=$2', keys),
    receipts: await q('SELECT * FROM client_events WHERE company_id=$1 AND user_id=$2 ORDER BY client_event_id', keys),
  };
});

it('permits PIN-free direct personal writes on read-only access and keeps batch transactions read-only', async () => {
  await db.asAdmin(q => q("UPDATE companies SET plan_state='trial', trial_ends_on=app._casablanca_day(now())-1 WHERE id=$1",[a.companyId]));
  const rows = () => personalRows(a.companyId,a.userIds.achats);
  const initial = await rows();
  expect(initial).toEqual({boards:[],preferences:[],receipts:[]});
  const batch = async (name: string, input: object) => {
    const entry = REGISTRY.get(name)!;
    const result = await runBatch({pool,sessions,now:() => new Date()},'newMember',
      {name:'imports.run',stepUp:false,shop:false},{},
      tx => tx.attempt(() => tx.run(entry,input)),{commit:true,allowEntry:candidate => candidate===entry});
    expect(result).toEqual({ok:false,status:403,code:'account_read_only'});
  };
  await batch('dashboards.list',{clientEventId:randomUUID()});
  expect(await rows()).toEqual(initial);

  const event = randomUUID();
  const [first,parallel] = await Promise.all([
    state('newMember','list',{},event), state('newMember','list'),
  ]);
  expect(parallel).toEqual(first);
  expect(await state('newMember','list',{},event)).toEqual(first);
  expect(first.dashboards.map(d => d.name)).toEqual(['Accueil']);
  const home = first.activeId;
  const bootstrapped = await rows();
  expect(bootstrapped.boards).toHaveLength(1);
  expect(bootstrapped.preferences).toHaveLength(1);
  expect(bootstrapped.receipts).toHaveLength(2);

  const edits = [{op:'resize',tile:'owed',size:'w'}];
  await batch('dashboards.save_layout',{id:home,version:1,edits,clientEventId:randomUUID()});
  expect(await rows()).toEqual(bootstrapped);

  const id = (await state('newMember','create',{name:'Essai'})).activeId;
  await state('newMember','rename',{id,name:'Suivi',icon:'star'});
  await state('newMember','reorder',{ids:[id,home]});
  await state('newMember','select',{id:home});
  const saved = await state('newMember','save_layout',{id:home,version:1,edits});
  expect(saved.dashboards.find(d=>d.id===home)?.version).toBe(2);
  await state('newMember','reset',{id:home,version:2});
  expect((await state('newMember','delete',{id})).dashboards.map(d=>d.id)).toEqual([home]);
  const business = await server.inject({method:'POST',url:'/v1/op/company.set_lock_confirmed_orders',
    headers:bearer('owner'),payload:{on:false}});
  expect([business.statusCode,business.json()]).toEqual([403,{code:'account_read_only'}]);
});

it('denies a blocked company before bootstrap and leaves no preference or event receipt',async () => {
  await db.asAdmin(q => q("UPDATE companies SET plan_state='locked' WHERE id=$1",[b.companyId]));
  const empty = {boards:[],preferences:[],receipts:[]};
  expect(await personalRows(b.companyId,b.userIds.finance)).toEqual(empty);
  const res = await call('blockedMember','list');
  expect([res.statusCode,res.json()]).toEqual([403,{code:'account_blocked'}]);
  expect(await personalRows(b.companyId,b.userIds.finance)).toEqual(empty);
});
