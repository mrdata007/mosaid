import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { CalcEstimate, OpOutput, projectsCalcCompare, purchaseOrdersCalcPlan } from '@erp/contract';
import { seedCompany, seedPartners, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedEstimateFixture, useAndConfirm, type EstimateFixture } from '../../db/test/fixtures/estimate.js';
import { buildServer } from '../src/server.js';
import { mirrorSessions, poolFor, testConfig } from './helpers.js';
import { lineToPatch, makeCalcClient, type CalcClient } from './calc-helpers.js';

let db: TestDb;
let co: SeededCompany;
let other: SeededCompany;
let fx: EstimateFixture;
let client: CalcClient;
let app: ReturnType<typeof buildServer>;
let pool: ReturnType<typeof poolFor>;
let customer: string, supplier: string;
const owner = 'bridge-owner';
const call = <T,>(name: string, input: object) => client.data<T>(name,owner,input);
const sql = (query: string, args: unknown[] = []) => db.asUser({ companyId: co.companyId, userId: co.userIds.owner, deviceId: co.deviceId },
  q => q<Record<string, unknown>>(query,args));
const admin = (query: string, args: unknown[] = []) => db.asAdmin(q => q<Record<string, unknown>>(query,args));
beforeAll(async () => {
  db = await createTestDb();
  co = await seedCompany(db,'Chiffrage');
  other = await seedCompany(db,'Autre société');
  fx = await seedEstimateFixture(db,co.companyId);
  ({customer,supplier} = await seedPartners(db,co));
  await db.asAdmin(q => q("UPDATE companies SET prices_include_vat=false,cost_basis='ht' WHERE id=$1",[co.companyId]));
  pool = poolFor(db);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(async (_c,token) => {
    const org = token === 'other' ? other : co;
    return { userId: org.userIds[token === 'worker' ? 'production' : 'owner'], companyId: org.companyId, deviceId: org.deviceId, isShop: false, pinVerifiedAt: new Date() };
  }) });
  client = makeCalcClient(app);
});
afterAll(async () => { await app?.close(); await pool?.end(); await db?.db.close(); });

async function win(e: CalcEstimate) {
  const q = await call<{quoteId:string}>('calc.to_quote',{clientEventId:randomUUID(),id:e.id,revision:e.revision,confirmLowMargin:true});
  await call('quotes.confirm',{quoteId:q.quoteId});
  return q.quoteId;
}

it('accepts one seeded chantier, reconciles a fractional section, buys the shortage and bills the subcontract without stock', async () => {
  const id = await client.create(owner,{templateKey:'libre',customerId:customer});
  let e = await client.get(owner,id);
  const section = e.sections[0]!;
  const group = randomUUID();
  const material = e.lines[0]!, service = e.lines[1]!;
  await client.save(owner,e,{
    groups:{upsert:[{id:group,title:'Atelier',position:1}],remove:[]},
    sections:{upsert:[{id:section.id,groupId:group,title:'Pièce',position:1,mode:'per_unit',priceNo:'1',unit:'piece',qty:'1.5'}],remove:[]},
    lines:{upsert:[
      {...lineToPatch(material),'kind':'material',costCategory:'material',itemId:fx.catalog.screw,unit:'box',qtyTyped:'10'},
      {...lineToPatch(service),kind:'subcontract',costCategory:'subcontract',label:'Galvanisation',unit:'h',qtyTyped:'1'},
    ],remove:[]},
  });
  e = await client.get(owner,id);
  await client.costs(owner,e,[{lineId:material.id,unitCostCentimes:501,costBasis:1},{lineId:service.id,unitCostCentimes:101,costBasis:1}]);
  e = await client.get(owner,id);
  expect(e.costCentimes).toBe(7667); // (10 × 501 + 101) × 1.5 = 7666.5
  expect((await client.op('projects.budget_from_calc',owner,{id})).body.code).toBe('invalid_transition');
  await win(e);
  const draft = String((await sql("SELECT app.create_project('Projet','placeholder:web') AS id"))[0]!.id);
  expect(await call('plan.status', {})).toMatchObject({ isOwner: true, tier: 'marches' });
  expect(await client.data('plan.status', 'worker', {})).toMatchObject({ isOwner: false });
  for (const op of ['projects.budget_from_calc', 'project_lots.seed_from_calc']) {
    expect((await client.op(op, 'worker', { id, projectId: draft })).body.code).toBe('forbidden_role');
  }
  const {projectId} = await call<{projectId:string}>('project_lots.seed_from_calc',{id,projectId:draft});
  expect(projectId).toBe(draft);
  expect(await call('project_lots.seed_from_calc',{id,projectId:draft})).toEqual({projectId});
  const compare = () => call<NonNullable<OpOutput<typeof projectsCalcCompare>>>('projects.calc_compare',{id});
  const before = await compare();
  expect(before).toMatchObject({plannedCentimes:7667,actualCentimes:0,byLot:{lots:[{name:'Atelier',plannedAmountCentimes:7667}]}});
  expect(before.byKind.find(k => k.kind==='subcontract')?.plannedCentimes).toBe(152);
  expect(before.byItem.find(i => i.itemId===fx.catalog.screw)?.plannedQty).toBe('1500');
  await expect(sql("UPDATE project_budget_lines SET planned_centimes=1 WHERE project_id=$1",[projectId])).rejects.toThrow('budget_frozen');
  const originalPlan = await call<OpOutput<typeof purchaseOrdersCalcPlan>>('purchase_orders.calc_plan',{id});
  const need = originalPlan.lines.find(l=>l.lineId===material.id)!;
  expect(Number(need.buyQty)).toBe(1500-Number(need.availableQty));
  expect(Number(need.availableQty)).toBeGreaterThan(0);
  const choices = originalPlan.lines.map(l=>({lineId:l.lineId,supplierId:supplier,unitPriceHtCentimes:l.kind==='material'?5:101,vatRateBp:2000}));
  const orders = await call<{ids:string[]}>('purchase_orders.create_from_calc',{id,choices});
  expect(orders.ids).toHaveLength(1);
  expect(await call('purchase_orders.create_from_calc',{id,choices})).toEqual(orders);
  const po=orders.ids[0]!;
  expect(await call('purchase_orders.get',{purchaseOrderId:po})).toMatchObject({status:'draft',projectId, lines:expect.arrayContaining([
    expect.objectContaining({itemId:null,itemName:'Galvanisation'}),expect.objectContaining({itemId:fx.catalog.screw}),
  ])});
  await sql('SELECT app.send_purchase_order($1)',[po]);
  const remaining=await sql('SELECT item_id FROM app.po_remaining($1)',[po]);
  expect(remaining).toEqual([{item_id:fx.catalog.screw}]);
  const header={supplier_id:supplier,supplier_ref:'ST-1',invoice_date:new Date().toISOString().slice(0,10)};
  const bill=String((await sql("SELECT app.propose_supplier_bill_once($1,NULL,'invoice',$2::jsonb,'[]'::jsonb,$3) AS id",[randomUUID(),JSON.stringify(header),po]))[0]!.id);
  expect(await sql("SELECT item_id,project_id,cost_kind FROM supplier_invoice_lines WHERE supplier_invoice_id=$1",[bill])).toEqual([{item_id:null,project_id:projectId,cost_kind:'subcontracting'}]);
  const drafted = await call<{lines:{description:string;poServiceLineId:string}[]}>('bills.get',{billId:bill});
  const source = drafted.lines[0]!;
  expect(source.poServiceLineId).toBeTruthy();
  expect(source).toMatchObject({ purchaseOrderId:po, receiptId:null, receiptNumber:null, receiptSourceNumber:null });
  const actualLine = {description:source.description,qty:1.5,lineTotalCentimes:240,vatCentimes:40,vatRateBp:2000};
  const totals = {totalCentimes:240,vatCentimes:40};
  await call('bills.update',{billId:bill,header:totals,lines:[actualLine]});
  await call('bills.update',{billId:bill,header:totals,lines:[{...actualLine,description:'Galvanisation réalisée',poServiceLineId:source.poServiceLineId}]});
  expect(await sql("SELECT project_id,cost_kind,po_service_line_id FROM supplier_invoice_lines WHERE supplier_invoice_id=$1",[bill]))
    .toEqual([{project_id:projectId,cost_kind:'subcontracting',po_service_line_id:source.poServiceLineId}]);
  await expect(sql("SELECT app.propose_supplier_bill_once($1,NULL,'invoice',$2::jsonb,'[]'::jsonb,$3)",[randomUUID(),JSON.stringify(header),po])).rejects.toThrow('empty_document');
  await expect(sql('SELECT app.confirm_supplier_invoice($1,NULL)',[bill])).rejects.toThrow('check_required');
  const check=String((await sql('SELECT app.request_supplier_invoice_check($1) AS id',[bill]))[0]!.id);
  await db.asUser({companyId:co.companyId,userId:co.userIds.checker,deviceId:co.deviceId},q=>q('SELECT app.decide_text_check($1,true)',[check]));
  await sql('SELECT app.confirm_supplier_invoice($1,NULL)',[bill]);
  const run = String((await sql('SELECT app.create_production_run($1,1,$2) AS id',[fx.product,projectId]))[0]!.id);
  await useAndConfirm(db,fx,run,fx.catalog.screw,fx.catalog.piece,'7',fx.production.e1);
  const after=await compare();
  expect(after.byItem.find(i => i.itemId === fx.catalog.screw)).toMatchObject({plannedQty:'1500',issuedQty:'7'});
  const sheet=await call<{actual:{totalCostCentimes:number}}>('projects.sheet',{projectId});
  expect(after.actualCentimes).toBe(sheet.actual.totalCostCentimes);
  expect(after.byKind.find(k => k.kind==='subcontract')?.actualCentimes).toBe(200);
  expect(after.actualCentimes).toBeGreaterThan(0);
  expect(after.actualMarginCentimes).toBe(before.actualMarginCentimes-after.actualCentimes);
  expect(after.byLot?.unassignedCentimes).toBe(after.actualCentimes);
  expect(await call('projects.calc_margins',{})).toEqual(expect.arrayContaining([expect.objectContaining({templateKey:'libre',jobs:1,actualMarginCentimes:after.actualMarginCentimes})]));
  expect((await client.op('projects.calc_compare','other',{id})).body.code).toBe('not_found');
  expect((await client.op('projects.calc_compare','worker',{id})).body.code).toBe('forbidden_role');
});


it('allocates stock once across repeated lines and creates separate drafts for the usual supplier and subcontractor', async () => {
  const prior = [{item_id:fx.catalog.screw,unit_id:fx.catalog.piece,qty:1,unit_price_centimes:7,vat_rate_bp:2000}];
  const ref = String((await sql('SELECT app.create_purchase_order($1,$2::jsonb,NULL) AS id',[supplier,JSON.stringify(prior)]))[0]!.id);
  await sql('SELECT app.send_purchase_order($1)',[ref]);
  const sub = await db.asAdmin(q => q<{id:string}>(
    "INSERT INTO suppliers(company_id,name,photo_path,created_by) VALUES ($1,'Poseur','placeholder:web',$2) RETURNING id",
    [co.companyId,co.userIds.owner]));
  const id = await client.create(owner,{templateKey:'libre',customerId:customer});
  let e = await client.get(owner,id);
  const material = {...lineToPatch(e.lines[0]!),kind:'material' as const,costCategory:'material' as const,
    itemId:fx.catalog.screw,unit:'piece',qtyTyped:'1500'};
  const repeat = {...material,id:randomUUID(),position:3};
  const service = {...lineToPatch(e.lines[1]!),kind:'subcontract' as const,costCategory:'subcontract' as const,unit:'h',qtyTyped:'2'};
  await client.save(owner,e,{lines:{upsert:[material,repeat,service],remove:[]}});
  e = await client.get(owner,id);
  await client.costs(owner,e,e.lines.map(l => ({lineId:l.id,unitCostCentimes:7,costBasis:1})));
  await win(await client.get(owner,id));
  const {projectId} = await call<{projectId:string}>('projects.budget_from_calc',{id});
  expect(await call('projects.budget_from_calc', { id })).toEqual({ projectId });
  expect(await call('projects.calc_compare', { id })).toMatchObject({ projectId, byLot: null });
  const plan = await call<OpOutput<typeof purchaseOrdersCalcPlan>>('purchase_orders.calc_plan',{id});
  const materials = plan.lines.filter(l => l.kind==='material');
  expect(materials).toHaveLength(2);
  expect(materials.map(l => l.supplierId)).toEqual([supplier,supplier]);
  const available = materials.reduce((sum,l) => sum+Number(l.availableQty),0);
  expect(available).toBeGreaterThan(0);
  expect(materials.filter(l => Number(l.availableQty)>0)).toHaveLength(1);
  expect(materials.reduce((sum,l) => sum+Number(l.buyQty),0)).toBe(3000-available);
  const choices = plan.lines.map(l => ({lineId:l.lineId,vatRateBp:2000,...(l.kind==='subcontract'?{supplierId:sub[0]!.id}:{})}));
  const result = await call<{ids:string[]}>('purchase_orders.create_from_calc',{id,choices});
  expect(result.ids).toHaveLength(2);
  const details = await Promise.all(result.ids.map(purchaseOrderId => call<{supplierId:string;status:string;projectId:string;receiptStatus:string;lines:unknown[]}>('purchase_orders.get',{purchaseOrderId})));
  expect(details).toEqual(expect.arrayContaining([
    expect.objectContaining({projectId,status:'draft',supplierId:supplier,lines:expect.arrayContaining([expect.objectContaining({itemId:fx.catalog.screw})])}),
    expect.objectContaining({projectId,status:'draft',supplierId:sub[0]!.id,receiptStatus:'not_required',lines:[expect.objectContaining({itemId:null})]}),
  ]));
});

it('snapshots real factory history and prepares one project-linked run per manufactured line across retries',async()=>{
  const id=await client.create(owner,{templateKey:'libre',customerId:customer});
  let e=await client.get(owner,id);
  const l=e.lines[0]!;
  await client.save(owner,e,{lines:{upsert:[{...lineToPatch(l),kind:'material',costCategory:'material',qtyTyped:'2',unit:null}],remove:[e.lines[1]!.id]}});
  e=await client.get(owner,id);
  const history=await call<{runs:number;per100Centimes:number}>('products.cost_for_calc',{lineId:l.id,productId:fx.product});
  expect(history.runs).toBe(3);
  await call('products.apply_calc_cost',{id,revision:e.revision,lineId:l.id,productId:fx.product});
  e=await client.get(owner,id);
  expect(e.lines[0]).toMatchObject({costSource:'factory',unitCostCentimes:history.per100Centimes,costBasis:100,costSourceRef:fx.product});
  expect(await call('calc.refresh_costs',{id})).toEqual([]);
  const refresh = {lineId:l.id,costSource:'factory',costSourceRef:fx.product};
  expect((await client.op('calc.costs_set',owner,{id,revision:e.revision,lines:[{...refresh,unitCostCentimes:history.per100Centimes+1}]})).body.code).toBe('stale');
  await client.costs(owner,e,[{...refresh,costSource:'factory',unitCostCentimes:history.per100Centimes}]);
  e=await client.get(owner,id);
  await win(e);
  const {projectId}=await call<{projectId:string}>('projects.budget_from_calc',{id});
  const runs=await call<{ids:string[]}>('runs.create_from_calc',{id});
  expect(runs.ids).toHaveLength(1);
  expect(await call('runs.create_from_calc',{id})).toEqual(runs);
  expect(await sql('SELECT product_id,project_id,quantity::text FROM production_runs WHERE id=$1',[runs.ids[0]])).toMatchObject([{product_id:fx.product,project_id:projectId}]);
  expect((await call<OpOutput<typeof purchaseOrdersCalcPlan>>('purchase_orders.calc_plan',{id})).lines).toEqual([]);
});

it('imports tender structure, writes unit cost only, and prices the bordereau in a separate human action',async()=>{
  const fields={reference:'MP-33',buyer_name:'Commune',object:'Pose',nature:'fournitures'};
  const tenderId=String((await sql('SELECT app.tender_create_once($1,$2::jsonb) AS id',[randomUUID(),JSON.stringify(fields)]))[0]!.id);
  const lotId=String((await sql("SELECT app.tender_lot_save($1,NULL,'{\"lot_no\":1,\"object\":\"Lot A\"}') AS id",[tenderId]))[0]!.id);
  await call('tender_lines.save',{tenderId,fields:{lotId,kind:'section',designation:'Ouvrages'}});
  const priceLine=await call<{id:string}>('tender_lines.save',{tenderId,fields:{lotId,kind:'prix',priceNo:'B2',designation:'Pose',unit:'m',quantity:12.5,unitPriceCentimes:1000,vatRateBp:2000}});
  const {id}=await call<{id:string}>('tender_lines.to_calc',{tenderId});
  expect(await call('tender_lines.to_calc',{tenderId})).toEqual({id});
  let e=await client.get(owner,id);
  expect(e.groups[0]?.title).toBe('Lot A');
  expect(e.sections[0]).toMatchObject({mode:'per_unit',title:'Ouvrages · Pose',priceNo:'B2'});
  expect((await client.op('tender_lines.cost_from_calc',owner,{id,tenderId,revision:e.revision})).body.code).toBe('calc_costs_missing');
  const line=randomUUID();
  await client.save(owner,e,{lines:{remove:[],upsert:[{id:line,sectionId:e.sections[0]!.id,position:1,kind:'labour',costCategory:'labour',label:'Pose',unit:'h',qtyTyped:'2',itemId:null,rateId:null,libraryRowId:null,inputs:{},qtyFormula:null,wasteBp:0,step:null,publishes:null,publishesBasis:'net',percentBase:null}]}});
  e=await client.get(owner,id);
  await client.costs(owner,e,[{lineId:line,unitCostCentimes:125}]);
  e=await client.get(owner,id);
  expect(await call('tender_lines.cost_from_calc',{tenderId,id,revision:e.revision})).toEqual({count:1});
  const costs=await db.asAdmin(q=>q('SELECT unit_price_centimes::int,estimated_unit_cost_centimes::int,estimated_cost_centimes::int FROM tender_price_lines WHERE id=$1',[priceLine.id]));
  expect(costs).toEqual([{unit_price_centimes:1000,estimated_unit_cost_centimes:250,estimated_cost_centimes:3125}]);
  expect(await call('tender_lines.price_from_calc',{lineId:priceLine.id,marginBp:2000})).toEqual({unitPriceCentimes:313});
});

it('B1/B4: a bordereau line with no printed quantity refuses the cost writeback (invalid_quantity, naming the line), before and after a quantity is typed on its section; no line gets a cost',async()=>{
  const fields={reference:'MP-35',buyer_name:'Commune',object:'Pose mixte',nature:'fournitures'};
  const tenderId=String((await sql('SELECT app.tender_create_once($1,$2::jsonb) AS id',[randomUUID(),JSON.stringify(fields)]))[0]!.id);
  const withQty=await call<{id:string}>('tender_lines.save',{tenderId,fields:{kind:'prix',priceNo:'Q1',designation:'Avec quantité',unit:'m',quantity:10,unitPriceCentimes:1000,vatRateBp:2000}});
  const noQty=await call<{id:string}>('tender_lines.save',{tenderId,fields:{kind:'prix',priceNo:'Q2',designation:'Sans quantité',unit:'m',unitPriceCentimes:1000,vatRateBp:2000}});
  const {id}=await call<{id:string}>('tender_lines.to_calc',{tenderId});
  let e=await client.get(owner,id);
  expect(e.sections).toHaveLength(2);
  // both sections are costed (a line each)
  await client.save(owner,e,{lines:{upsert:e.sections.map((s,i)=>labourLine(s.id,'Pose',i+1)),remove:[]}});
  e=await client.get(owner,id);
  await client.costs(owner,e,e.lines.map(l=>({lineId:l.id,unitCostCentimes:125})));
  e=await client.get(owner,id);
  const written=()=>db.asAdmin(q=>q<{estimated_unit_cost_centimes:number|null}>('SELECT id::text,estimated_unit_cost_centimes FROM tender_price_lines WHERE id=ANY($1::uuid[])',[[withQty.id,noQty.id]]));
  const refuse=async()=>{
    const r=await client.op('tender_lines.cost_from_calc',owner,{tenderId,id,revision:e.revision});
    expect([r.status,r.body.code]).toEqual([400,'invalid_quantity']);
    expect((await written()).every(x=>x.estimated_unit_cost_centimes===null)).toBe(true); // nothing half-written
  };
  await refuse();
  // the owner types 7 on the blank section (or a model guessed it): still refused, the tender line itself still has no quantity
  const blank=e.sections.find(s=>Number(s.qty)===0)!;
  await client.save(owner,e,{sections:{upsert:[{id:blank.id,groupId:blank.groupId,position:blank.position,title:blank.title,mode:'per_unit',priceNo:blank.priceNo,unit:blank.unit,qty:'7'}],remove:[]}});
  e=await client.get(owner,id);
  expect(Number(e.sections.find(s=>s.id===blank.id)!.qty)).toBe(7);
  await refuse();
});

const labourLine=(sectionId:string,label:string,position=1)=>({id:randomUUID(),sectionId,position,kind:'labour' as const,costCategory:'labour' as const,label,unit:'h',qtyTyped:'2',itemId:null,rateId:null,libraryRowId:null,inputs:{},qtyFormula:null,wasteBp:0,step:null,publishes:null,publishesBasis:'net' as const,percentBase:null});

it('refuses the tender cost writeback while a section outside the bordereau carries cost, never dropping it',async()=>{
  const fields={reference:'MP-34',buyer_name:'Commune',object:'Voirie',nature:'fournitures'};
  const tenderId=String((await sql('SELECT app.tender_create_once($1,$2::jsonb) AS id',[randomUUID(),JSON.stringify(fields)]))[0]!.id);
  const lotId=String((await sql("SELECT app.tender_lot_save($1,NULL,'{\"lot_no\":1,\"object\":\"Lot V\"}') AS id",[tenderId]))[0]!.id);
  const priceLine=await call<{id:string}>('tender_lines.save',{tenderId,fields:{lotId,kind:'prix',priceNo:'C1',designation:'Bordure',unit:'m',quantity:10,unitPriceCentimes:1000,vatRateBp:2000}});
  const {id}=await call<{id:string}>('tender_lines.to_calc',{tenderId});
  let e=await client.get(owner,id);
  const mapped=e.sections[0]!;
  const extra=randomUUID();
  const extraLine=labourLine(extra,'Installation');
  await client.save(owner,e,{
    sections:{upsert:[{id:extra,groupId:null,position:2,title:'Installation de chantier',mode:'lines',priceNo:null,unit:null,qty:null}],remove:[]},
    lines:{upsert:[labourLine(mapped.id,'Pose'),extraLine],remove:[]},
  });
  e=await client.get(owner,id);
  await client.costs(owner,e,e.lines.map(l=>({lineId:l.id,unitCostCentimes:125})));
  e=await client.get(owner,id);
  expect(e.sections.find(x=>x.id===extra)?.costCentimes).toBe(250);
  expect((await client.op('tender_lines.cost_from_calc',owner,{tenderId,id,revision:e.revision})).body.code).toBe('calc_unallocated_cost');
  const untouched=await db.asAdmin(q=>q('SELECT estimated_unit_cost_centimes FROM tender_price_lines WHERE id=$1',[priceLine.id]));
  expect(untouched).toEqual([{estimated_unit_cost_centimes:null}]);
  // The owner moves that cost out (here: removes it); the writeback then goes through.
  await client.save(owner,e,{lines:{upsert:[],remove:[extraLine.id]}});
  e=await client.get(owner,id);
  expect(await call('tender_lines.cost_from_calc',{tenderId,id,revision:e.revision})).toEqual({count:1});
  const written=await db.asAdmin(q=>q('SELECT estimated_unit_cost_centimes::int FROM tender_price_lines WHERE id=$1',[priceLine.id]));
  expect(written).toEqual([{estimated_unit_cost_centimes:250}]);
});

it('seeds a budget from a calculation with frais généraux and an « Aléas / risque » line, to the centime',async()=>{
  const id=await client.create(owner,{templateKey:'libre',customerId:customer});
  let e=await client.get(owner,id);
  const [l1,l2]=e.lines;
  const free={...lineToPatch(l1!),qtyFormula:null,inputs:{},percentBase:null};
  const pct={...free,qtyTyped:null,unit:null,kind:'percent' as const,percentBase:{scope:'before' as const,categories:[]}};
  await client.save(owner,e,{lines:{upsert:[
    {...lineToPatch(l1!),kind:'labour',costCategory:'labour',label:'Maçon',unit:'h',qtyTyped:'40',itemId:null},
    {...lineToPatch(l2!),kind:'subcontract',costCategory:'subcontract',label:'Étanchéité',unit:'forfait',qtyTyped:'1'},
    {...pct,id:randomUUID(),position:3,costCategory:'overhead',label:'Frais généraux (%)'},
    {...pct,id:randomUUID(),position:4,costCategory:'risk',label:'Aléas / risque (%)'},
  ],remove:[]}});
  e=await client.get(owner,id);
  const byLabel=(label:string)=>e.lines.find(l=>l.label===label)!;
  await client.costs(owner,e,[
    {lineId:byLabel('Maçon').id,unitCostCentimes:8000},{lineId:byLabel('Étanchéité').id,unitCostCentimes:123457},
    {lineId:byLabel('Frais généraux (%)').id,percentBp:800},{lineId:byLabel('Aléas / risque (%)').id,percentBp:500},
  ]);
  e=await client.get(owner,id);
  const risk=e.lines.find(l=>l.costCategory==='risk')!;
  expect(risk.costCentimes).toBeGreaterThan(0);
  await win(e);
  await call('projects.budget_from_calc',{id});
  const compare=await call<NonNullable<OpOutput<typeof projectsCalcCompare>>>('projects.calc_compare',{id});
  expect(compare.plannedCentimes).toBe(e.costCentimes);
  expect(compare.byKind.reduce((n,k)=>n+k.plannedCentimes,0)).toBe(e.costCentimes);
  expect(compare.byKind.find(k=>k.kind==='risk')).toEqual({kind:'risk',plannedCentimes:risk.costCentimes,actualCentimes:null});
  expect(compare.byKind.find(k=>k.kind==='overhead')?.plannedCentimes).toBeGreaterThan(0);
});

it('refuses to seed lots into a draft chantier that already has lots, as for a typed budget',async()=>{
  const id=await client.create(owner,{templateKey:'libre',customerId:customer});
  let e=await client.get(owner,id);
  await client.save(owner,e,{lines:{upsert:[],remove:[e.lines[1]!.id]}});
  e=await client.get(owner,id);
  await client.costs(owner,e,[{lineId:e.lines[0]!.id,unitCostCentimes:1000}]);
  await win(await client.get(owner,id));
  const draft=String((await sql("SELECT app.create_project('Chantier existant','placeholder:web') AS id"))[0]!.id);
  await sql("SELECT app.create_chantier_once(gen_random_uuid(),$1,NULL,NULL,'{}'::jsonb,'direct',NULL)",[draft]);
  await sql(`SELECT app.save_project_lot($1,'{"name":"Gros œuvre","planned_amount_centimes":50000}'::jsonb)`,[draft]);
  expect((await client.op('project_lots.seed_from_calc',owner,{id,projectId:draft})).body.code).toBe('calc_budget_not_empty');
  expect(await admin('SELECT name,planned_amount_centimes::int FROM project_lots WHERE project_id=$1',[draft])).toEqual([{name:'Gros œuvre',planned_amount_centimes:50000}]);
  expect(await admin('SELECT count(*)::int AS n FROM project_budget_lines WHERE project_id=$1',[draft])).toEqual([{n:0}]);
  expect(await admin('SELECT count(*)::int AS n FROM calc_project_links WHERE estimate_id=$1',[id])).toEqual([{n:0}]);
});

it('keeps a manufactured line manufactured after a typed override and an « Et si… » version: a run, no purchase',async()=>{
  const id=await client.create(owner,{templateKey:'libre',customerId:customer});
  let e=await client.get(owner,id);
  const l=e.lines[0]!;
  await client.save(owner,e,{lines:{upsert:[{...lineToPatch(l),kind:'material',costCategory:'material',qtyTyped:'3',unit:null}],remove:[e.lines[1]!.id]}});
  e=await client.get(owner,id);
  await call('products.apply_calc_cost',{id,revision:e.revision,lineId:l.id,productId:fx.product});
  e=await client.get(owner,id);
  await client.costs(owner,e,[{lineId:l.id,unitCostCentimes:99999}]);
  e=await client.get(owner,id);
  expect(e.lines[0]).toMatchObject({costSource:'typed',unitCostCentimes:99999});
  const v2=(await call<{id:string}>('calc.whatif_version',{clientEventId:randomUUID(),id,changes:[{category:'material',pctBp:1000}]})).id;
  const copy=await client.get(owner,v2);
  expect(copy.lines).toHaveLength(1);
  expect(copy.lines[0]!.costSource).not.toBe('factory');
  expect(copy.lines[0]!.unitCostCentimes).toBeGreaterThan(99999);
  expect(await admin('SELECT factory_product_id FROM calc_lines WHERE estimate_id=$1',[v2])).toEqual([{factory_product_id:fx.product}]);
  await win(copy);
  const {projectId}=await call<{projectId:string}>('projects.budget_from_calc',{id:v2});
  const runs=await call<{ids:string[]}>('runs.create_from_calc',{id:v2});
  expect(runs.ids).toHaveLength(1);
  expect(await sql('SELECT product_id,project_id,quantity::float8 AS qty FROM production_runs WHERE id=$1',[runs.ids[0]])).toEqual([{product_id:fx.product,project_id:projectId,qty:3}]);
  const runId = runs.ids[0]!;
  expect(await call('runs.get', { runId })).toMatchObject({ canReplan: false });
  expect((await client.op('runs.split', owner, { clientEventId: randomUUID(), runId, expectedQuantity: 3, quantity: 1, reason: 'test' })).body.code).toBe('invalid_transition');
  expect((await client.op('runs.cancel', owner, { runId, untouchedQuantity: 3, reason: 'test' })).body.code).toBe('invalid_transition');
  expect(await call('runs.get', { runId })).toMatchObject({ quantity: '3.000', status: 'open' });
  expect((await call<OpOutput<typeof purchaseOrdersCalcPlan>>('purchase_orders.calc_plan',{id:v2})).lines).toEqual([]);
  // Changing what the line is (here its kind) drops the product: the line is no longer made.
  const v3=await client.get(owner,(await call<{id:string}>('calc.revise',{clientEventId:randomUUID(),id:v2})).id);
  await client.save(owner,v3,{lines:{upsert:[{...lineToPatch(v3.lines[0]!),kind:'subcontract',costCategory:'subcontract',unit:'forfait'}],remove:[]}});
  expect(await admin('SELECT factory_product_id FROM calc_lines WHERE estimate_id=$1',[v3.id])).toEqual([{factory_product_id:null}]);
});

async function madeLine(title:string){
  const id=await client.create(owner,{templateKey:'libre',customerId:customer,title});
  let e=await client.get(owner,id);
  const l=e.lines[0]!;
  await client.save(owner,e,{lines:{upsert:[{...lineToPatch(l),kind:'material',costCategory:'material',qtyTyped:'2',unit:null}],remove:[e.lines[1]!.id]}});
  e=await client.get(owner,id);
  await call('products.apply_calc_cost',{id,revision:e.revision,lineId:l.id,productId:fx.product});
  return {id,lineId:l.id};
}
const productOf=async(lineId:string)=>(await admin('SELECT factory_product_id FROM calc_lines WHERE id=$1',[lineId]))[0]!.factory_product_id;

it('a stock value or a reference figure keeps a made line made: CMUP and a reference-table row, then a run and no purchase',async()=>{
  const {id,lineId}=await madeLine('Fabriqué CMUP');
  await client.costs(owner,await client.get(owner,id),[{lineId,unitCostCentimes:4321,costSource:'cmup',costBasis:100}]);
  expect(await productOf(lineId)).toBe(fx.product);
  await client.costs(owner,await client.get(owner,id),[{lineId,unitCostCentimes:4400,costSource:'library',costSourceRef:'lib:ratios-acier',costBasis:100}]);
  expect(await productOf(lineId)).toBe(fx.product);
  await win(await client.get(owner,id));
  await call('projects.budget_from_calc',{id});
  expect((await call<{ids:string[]}>('runs.create_from_calc',{id})).ids).toHaveLength(1);
  expect((await call<OpOutput<typeof purchaseOrdersCalcPlan>>('purchase_orders.calc_plan',{id})).lines).toEqual([]);
});

it('a real purchase price makes a made line bought: a supplier price-list row clears the product, the line is purchased and no run is made',async()=>{
  const {id,lineId}=await madeLine('Fabriqué puis acheté');
  // A reference-table pick first (kept), then a price-list row on the same source 'library' (cleared: the reference counts).
  await client.costs(owner,await client.get(owner,id),[{lineId,unitCostCentimes:4400,costSource:'library',costSourceRef:'lib:ratios-acier',costBasis:100}]);
  expect(await productOf(lineId)).toBe(fx.product);
  await client.costs(owner,await client.get(owner,id),[{lineId,unitCostCentimes:4500,costSource:'library',costSourceRef:`pl:${randomUUID()}:v1`,costBasis:100}]);
  expect(await productOf(lineId)).toBeNull();
  await win(await client.get(owner,id));
  await call('projects.budget_from_calc',{id});
  expect((await call<{ids:string[]}>('runs.create_from_calc',{id})).ids).toEqual([]);
  expect((await call<OpOutput<typeof purchaseOrdersCalcPlan>>('purchase_orders.calc_plan',{id})).lines.map(l=>l.lineId)).toEqual([lineId]);
});

it('a last purchase price also makes a made line bought',async()=>{
  const {id,lineId}=await madeLine('Fabriqué dernier achat');
  await client.costs(owner,await client.get(owner,id),[{lineId,unitCostCentimes:4500,costSource:'last_purchase',costBasis:100}]);
  expect(await productOf(lineId)).toBeNull();
});

it('lets the buyer skip a line, so one free material line no longer blocks every order',async()=>{
  const id=await client.create(owner,{templateKey:'libre',customerId:customer});
  let e=await client.get(owner,id);
  const [l1,l2]=e.lines;
  await client.save(owner,e,{lines:{upsert:[
    {...lineToPatch(l1!),kind:'material',costCategory:'material',label:'Sable',itemId:null,unit:'kg',qtyTyped:'200'},
    {...lineToPatch(l2!),kind:'material',costCategory:'material',label:'Vis',itemId:fx.catalog.screw,unit:'piece',qtyTyped:'50000'},
  ],remove:[]}});
  e=await client.get(owner,id);
  await client.costs(owner,e,e.lines.map(x=>({lineId:x.id,unitCostCentimes:7,costBasis:1})));
  await win(await client.get(owner,id));
  await call('projects.budget_from_calc',{id});
  const sand=l1!.id, screw=l2!.id;
  const plan=await call<OpOutput<typeof purchaseOrdersCalcPlan>>('purchase_orders.calc_plan',{id});
  expect(plan.lines.find(x=>x.lineId===sand)).toMatchObject({itemId:null,buyQty:null,skipped:false});
  const buy={lineId:screw,supplierId:supplier,unitPriceHtCentimes:7,vatRateBp:2000};
  expect((await client.op('purchase_orders.create_from_calc',owner,{id,choices:[buy]})).body.code).toBe('calc_purchase_incomplete');
  const skipped=await call<OpOutput<typeof purchaseOrdersCalcPlan>>('purchase_orders.calc_plan',{id,choices:[{lineId:sand,skip:true}]});
  expect(skipped.lines.find(x=>x.lineId===sand)).toMatchObject({buyQty:'0',skipped:true});
  expect(Number(skipped.lines.find(x=>x.lineId===screw)!.buyQty)).toBeGreaterThan(0);
  const orders=await call<{ids:string[]}>('purchase_orders.create_from_calc',{id,choices:[buy,{lineId:sand,skip:true}]});
  expect(orders.ids).toHaveLength(1);
  const po=await call<{lines:{itemId:string|null}[]}>('purchase_orders.get',{purchaseOrderId:orders.ids[0]});
  expect(po.lines.map(x=>x.itemId)).toEqual([fx.catalog.screw]);
});

it('refuses AI, insufficient plans and disabled construction bridges',async()=>{
  const id=randomUUID();
  const ctx={companyId:co.companyId,userId:co.userIds.owner,deviceId:co.deviceId};
  for(const s of ['app.projects_calc_margins()','app.projects_calc_compare($1)','app.runs_create_from_calc($1)','app.product_cost_for_calc($1,$1)','app.tender_lines_to_calc($1)',"app.calc_purchase_plan($1,'[]')"]){
    await expect(db.asUser(ctx,async q=>{await q("SELECT set_config('app.ai_channel','1',true)");return q('SELECT '+s,s.includes('$1')?[id]:[]);})).rejects.toThrow('forbidden_role');
  }
  await db.asAdmin(q=>q("UPDATE companies SET plan_tier='atelier' WHERE id=$1",[co.companyId]));
  try {
    for(const [name,input] of [['projects.budget_from_calc',{id}],['projects.calc_compare',{id}],['runs.create_from_calc',{id}],['products.cost_for_calc',{lineId:id,productId:id}],['tender_lines.to_calc',{tenderId:id}]] as const){
      expect((await client.op(name,owner,input)).body.code,name).toBe('plan_module_locked');
    }
    expect((await client.op('purchase_orders.create_from_calc',owner,{id,choices:[]})).body.code).toBe('not_found');
  } finally {
    await db.asAdmin(q=>q("UPDATE companies SET plan_tier='marches' WHERE id=$1",[co.companyId]));
  }
});
