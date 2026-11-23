import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { openPg } from '../src/db.js';

let db: TestDb;
let a: SeededCompany;
let b: SeededCompany;
beforeAll(async () => {
  db = await createTestDb();
  a = await seedCompany(db, 'Tableaux A');
  b = await seedCompany(db, 'Tableaux B');
});
afterAll(async () => { await db?.db.close(); });
const ctx = (s: SeededCompany, who: keyof SeededCompany['userIds'] = 'owner'): UserCtx => ({ companyId: s.companyId, userId: s.userIds[who] });
interface Slot { tile: string; size: string }
interface Board { id: string; name: string; layout: Slot[]; position: number; version: number; defaultPresentation: boolean }
interface State { activeId: string; dashboards: Board[] }
const statement = 'SELECT app.dashboard_once($1,$2,$3::jsonb) AS state';
const op = (user: UserCtx, action: string, payload: object = {}, event = randomUUID()) =>
  db.asUser(user, async q => (await q<{state: State}>(statement, [action,event,JSON.stringify(payload)]))[0]!.state);

it('initializes once and isolates memberships, events, selection and layout', async () => {
  const alice = ctx(a,'office');
  const event = randomUUID();
  const initial = await op(alice,'list',{},event);
  expect(initial.dashboards).toHaveLength(1);
  const first = initial.activeId;
  expect(initial.dashboards[0]).toMatchObject({ id:first, name:'Accueil', defaultName:true, version:1, defaultPresentation:true });
  expect(initial.dashboards[0]!.layout.map(s => s.tile)).toEqual(['owed','owe','cash','check','activities','attendance','requests','papers','tenders','reco','purchases','stock','sites','photos']);
  expect(await op(alice,'list',{},event)).toEqual(initial);
  await expect(op(ctx(a),'list',{},event)).rejects.toThrow('invalid_event');
  const createEvent = randomUUID();
  const create = {name:'المال', icon:'cash'};
  const next = await op(alice,'create',create,createEvent);
  const id = next.activeId;
  expect(next.dashboards[1]).toMatchObject({id, layout:[],defaultName:false,defaultPresentation:false});
  await op(alice,'select',{id:first});
  expect((await op(alice,'create',create,createEvent)).activeId).toBe(first);
  await expect(op(alice,'create',{name:'changed'},createEvent)).rejects.toThrow('invalid_event');
  await db.asAdmin(q => q('INSERT INTO memberships(company_id,user_id,role_id) VALUES ($1,$2,$3)', [b.companyId,alice.userId,b.roleIds.owner]));
  for (const user of [ctx(a), {...alice,companyId:b.companyId}]) {
    for (const [action,body] of Object.entries({select:{id}, rename:{id,name:'X',icon:null}, delete:{id}, reset:{id,version:1}, save_layout:{id,version:1,edits:[]}, reorder:{ids:[id]}})) {
      await expect(op(user,action,body)).rejects.toThrow('not_found');
    }
    expect((await op(user,'list')).dashboards.some(d => d.id === id)).toBe(false);
  }
  const order = await op(alice,'reorder',{ids:[id,first]});
  expect(order.dashboards.map(d => d.id)).toEqual([id,first]);
  await expect(op(alice,'reorder',{ids:[id,id]})).rejects.toThrow('not_found');
  await op(alice,'rename',{id,name:'Mon jour',icon:null});
  await op(alice,'select',{id});
  const deletion = randomUUID();
  expect((await op(alice,'delete',{id},deletion)).activeId).toBe(first);
  expect((await op(alice,'delete',{id},deletion)).dashboards).toHaveLength(1);
  await expect(op(alice,'delete',{id:first})).rejects.toThrow('last_dashboard');
  await expect(db.asUser(alice,q => q('SELECT * FROM user_dashboards'))).rejects.toMatchObject({code:'42501'});
  await db.asAdmin(q => q('DELETE FROM memberships WHERE company_id=$1 AND user_id=$2',[b.companyId,alice.userId]));
  for (const table of ['user_dashboards','user_dashboard_preferences']) {
    expect(await db.asAdmin(q => q('SELECT user_id FROM ' + table + ' WHERE company_id=$1 AND user_id=$2',[b.companyId,alice.userId]))).toEqual([]);
  }
  await expect(op({...alice,companyId:b.companyId},'list')).rejects.toThrow('not_member');
});

it('preserves opaque slots and rejects stale, oversized or malformed writes atomically', async () => {
  const user = ctx(b,'office');
  const id = (await op(user,'create',{name:'Layout'})).activeId;
  const future = {tile:'future',size:'m'};
  await db.asAdmin(q => q('UPDATE user_dashboards SET layout=$2 WHERE id=$1',[id,JSON.stringify([future])]));
  const edits = [{op:'add',tile:'cash',size:'s',after:null},{op:'add',tile:'owed',size:'s',after:'cash'},
    {op:'resize',tile:'cash',size:'w'},{op:'move',tile:'cash',after:'owed'}];
  const event = randomUUID();
  const payload = {id,version:1,edits};
  const saved = await op(user,'save_layout',payload,event);
  const layout = [{tile:'owed',size:'s'},{tile:'cash',size:'w'},future];
  expect(saved.dashboards[1]).toMatchObject({version:2,layout});
  expect(await op(user,'save_layout',payload,event)).toEqual(saved);
  expect(await op(user,'save_layout',payload)).toEqual({code:'conflict',version:2,layout});
  for (const edit of [{op:'add',tile:'cash',size:'s',after:null},{op:'remove',tile:'future'},
    {op:'add',tile:'new',size:'s',after:null},{op:'resize',tile:'cash',size:'x'},
    {op:'move',tile:'cash',after:'cash'},{op:'remove',tile:'cash',name:'extra'}]) {
    await expect(op(user,'save_layout',{id,version:2,edits:[edit]})).rejects.toThrow('invalid_input');
  }
  const full = Array.from({length:24}, (_,i) => ({tile:'next'+i,size:'s'}));
  await db.asAdmin(q => q('UPDATE user_dashboards SET layout=$2 WHERE id=$1',[id,JSON.stringify(full)]));
  await expect(op(user,'save_layout',{id,version:2,edits:[edits[0]]})).rejects.toThrow('invalid_input');
  const reset = await op(user,'reset',{id,version:2});
  expect(reset.dashboards[1]).toMatchObject({name:'Layout',version:3,defaultPresentation:true});
  for (let i=2;i<10;i++) await op(user,'create',{name:'Essai '+i});
  await expect(op(user,'create',{name:'Onze'})).rejects.toThrow('too_many');
});

it('enforces slot shape and supported sizes even for direct administrative writes', async () => {
  const actor = ctx(a,'finance');
  const {activeId} = await op(actor,'list');
  for (const slot of [null, {}, {tile:'opaque'}, {tile:'opaque',size:null}, {tile:null,size:'s'},
    {tile:'opaque',size:'x'}, {tile:'opaque',size:'s',amount:1}]) {
    const layout = [{tile:'cash',size:'s'},slot];
    await expect(db.asAdmin(q => q('UPDATE user_dashboards SET layout=$2::jsonb WHERE id=$1',
      [activeId,JSON.stringify(layout)]))).rejects.toMatchObject({code:'23514'});
  }
});

it.skipIf(!process.env.TEST_DATABASE_URL)('serializes parallel first calls, cap checks and last-board deletes on PG16', async () => {
  const user = ctx(b,'rh');
  async function independent(action: string, body = {}) {
    const conn = await openPg(db.url!);
    try {
      await conn.exec('BEGIN');
      await conn.exec('SET LOCAL ROLE app_user');
      await conn.query("SELECT set_config('app.company_id',$1,true),set_config('app.user_id',$2,true)", [user.companyId,user.userId]);
      const [row] = await conn.query<{state: State}>(statement,[action,randomUUID(),JSON.stringify(body)]);
      await conn.exec('COMMIT');
      return row!.state;
    } finally { await conn.close(); }
  }
  const opened = await Promise.all([independent('list'),independent('list')]);
  expect(opened[0]).toEqual(opened[1]);
  for (let i=1;i<9;i++) await op(user,'create',{name:'Essai '+i});
  const adds = await Promise.allSettled([independent('create',{name:'A'}),independent('create',{name:'B'})]);
  expect(adds.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  const {dashboards} = await op(user,'list');
  for (const board of dashboards.slice(2)) await op(user,'delete',{id:board.id});
  const deletes = await Promise.allSettled(dashboards.slice(0,2).map(({id}) => independent('delete',{id})));
  expect(deletes.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  expect((await op(user,'list')).dashboards).toHaveLength(1);
});
