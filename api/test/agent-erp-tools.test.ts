import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { customersList, isPlanReadOp, suppliersList } from '@erp/contract';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { salesTools, type SalesRuntime } from '../src/agent/tools/erp/index.js';
import { deriveOpEventId, type CommitContext, type Preview } from '../src/agent/types.js';
import { aiChannel } from '../src/ai/channel.js';
import { REGISTRY } from '../src/registry/index.js';
import { runOp, runBatch, type ExecDeps } from '../src/executor.js';
import { fakeSessions, poolFor } from './helpers.js';

type Approval = {tool:string;input:unknown;clientEventId:string;preview:Preview;sourceDigest?:string;lang:'fr'|'ar';ops:readonly string[]};
let db: TestDb;
let company: InvoicingCo;
let exec: ExecDeps;
const gate = {name:'agent.erp_test', shop:false, stepUp:false};
const context = {now:()=>new Date(),token:'owner', threadId:randomUUID(), lang:'fr' as const, signal:new AbortController().signal, aiChannel:true};
const person = {...context, aiChannel:false as const};

// A test substitute for the B2 locked approval callback. No production approval
// records, runtime state or server-side bypass are installed by the ERP package.
function fixture() {
  let approved: Approval | undefined;
  const writes: string[] = [];
  const runtime: SalesRuntime = {
    read: (ctx, work) => runBatch({...exec,aiChannel:true}, ctx.token, gate, {}, work,
      {commit:false,allowEntry: entry => isPlanReadOp(entry.op.name)}),
  };
  async function commit<T>(work:(ctx:CommitContext)=>Promise<T>) {
    const row = approved;
    if (!row) throw new Error('approval_required');
    const result = await runBatch(exec, person.token, gate, {}, tx => work({...person, approved:{
      actionId:randomUUID(), tool:row.tool, clientEventId:row.clientEventId, preview:row.preview, tx,
      stored:{logicalInput:row.input,lang:row.lang,sourceDigest:row.sourceDigest!},
      eventIdFor:index=>deriveOpEventId(row.clientEventId,index),
    }}), {commit:true, requireFullPlan:true, allowEntry(entry) {
      if (!row.ops.includes(entry.op.name)) return false;
      if (!isPlanReadOp(entry.op.name)) writes.push(entry.op.name);
      return true;
    }});
    approved=undefined;
    return result;
  }
  return {tools:salesTools(runtime),writes,commit,approve(row:Approval){approved=row;}};
}

beforeAll(async () => {
  db = await createTestDb();
  company = await seedInvoicing(db,'ERP approvals');
  await db.asUser(company.as('owner'),async q=>{
    await q('SELECT app.set_company_prices_include_vat(false)');
    await q('SELECT app.save_item($1::jsonb)',[JSON.stringify({
      id:company.chair,sale_price_centimes:150000,sale_vat_rate_bp:2000,
    })]);
  });
  exec = {pool:poolFor(db),now:()=>new Date(),sessions:fakeSessions({
    owner:{...company.as('owner'),deviceId:company.co.deviceId},
    checker:{...company.as('checker'),deviceId:company.co.deviceId},
  })};
},600000);
afterAll(async()=>{await exec?.pool.end();await db?.db.close();});

describe('ERP proposals and approval-bound commits',()=>{
  it('exposes only replay-safe writes and refuses model or unbound execution', async()=>{
    const {tools,writes}=fixture();
    expect(Object.keys(tools).sort()).toEqual(['acceptQuote','createCustomer','createQuote','createSupplier','draftInboxBill','draftInvoice','draftJournal','draftPurchaseOrder','draftReceipt','draftTransfer','inspectInvoice','proposePayment','resolveCustomer']);
    expect(tools.proposePayment.ops).toEqual(['me.permissions', 'invoices.get', 'payments.propose']);
    expect(tools.proposePayment.needsPin).toBe(false);
    const tool=tools.createQuote;
    expect(tool.requiredPermission).toBe('sales.manage');
    expect(tool.needsPin).toBe(false);
    expect(Object.isFrozen(tool.ops)).toBe(true);
    const input={customerId:company.p.customer,lines:[{item:'Chaise',quantity:2}]};
    const id=randomUUID();
    await expect(tool.commit(person,input,id)).rejects.toThrow('approval_required');
    await expect(aiChannel(()=>tool.commit(person,input,id))()).rejects.toThrow('approval_required');
    expect(writes).toEqual([]);
  });

  it('binds supplier creation to the preview and invalidates competing approvals', async()=>{
    const {tools,approve,commit,writes}=fixture();
    const tool=tools.createSupplier;
    expect(tool.requiredPermission).toBe('partners.edit');
    expect(tool.ops).toEqual(['suppliers.list','suppliers.create']);
    await db.asUser(company.as('owner'),q=>q("SELECT app.create_supplier('Madrasa Equipement','placeholder:web','{}'::jsonb)"));
    const input={name:'Rasa'};
    const list = REGISTRY.get('suppliers.list')!;
    const search = { field: 'name', text: input.name };
    expect(await runOp(exec, list, 'owner', suppliersList.input.parse({ search }))).toMatchObject({ total: 1 });
    expect(await runOp(exec, list, 'owner', suppliersList.input.parse({ search, exactName: true }))).toMatchObject({ total: 0 });
    const id=randomUUID();
    await expect(tool.commit(person,input,id)).rejects.toThrow('approval_required');
    const proposed=await tool.propose(context,input);
    expect(proposed.preview.records).toMatchObject([{type:'supplier',id:null,label:input.name}]);
    expect(proposed.preview.summary[1]).toContain('vérification');
    const row={...proposed,input,tool:tool.name,ops:tool.ops,clientEventId:id,lang:'fr' as const};
    approve({...row,preview:{...row.preview,summary:['Autre fournisseur']}});
    await expect(commit(ctx=>tool.commit(ctx,input,id))).rejects.toThrow('stale_proposal');
    expect(writes).toEqual([]);
    approve(row);
    const {resultRefs}=await commit(ctx=>tool.commit(ctx,input,id));
    expect(resultRefs).toEqual([{type:'supplier',id:expect.any(String)}]);
    const other=randomUUID();
    approve({...row,clientEventId:other});
    await expect(commit(ctx=>tool.commit(ctx,input,other))).rejects.toThrow('stale_proposal');
    await expect(tool.propose(context,input)).rejects.toThrow('supplier_exists');
    expect(writes).toEqual(['suppliers.create']);
  });

  it('creates a customer only under approval and makes a competing proposal stale', async()=>{
    const {tools,approve,commit,writes}=fixture();
    const tool=tools.createCustomer;
    expect(tool.requiredPermission).toBe('partners.edit');
    expect(tool.needsPin).toBe(false);
    const input={name:'Atelier de la Plage'};
    const id=randomUUID();
    await expect(tool.commit(person,input,id)).rejects.toThrow('approval_required');
    const proposed=await tool.propose(context,input);
    expect(proposed.preview.summary).toEqual([input.name,'Type par défaut : entreprise']);
    expect(proposed.preview.records).toMatchObject([{type:'customer',id:null,label:input.name}]);
    expect(writes).toEqual([]);
    const row={...proposed,input,tool:tool.name,ops:tool.ops,clientEventId:id,lang:'fr' as const};
    approve(row);
    const {resultRefs}=await commit(ctx=>tool.commit(ctx,input,id));
    expect(resultRefs).toEqual([{type:'customer',id:expect.any(String)}]);
    const other=randomUUID();
    approve({...row,clientEventId:other});
    await expect(commit(ctx=>tool.commit(ctx,input,other))).rejects.toThrow('stale_proposal');
    expect(writes).toEqual(['customers.create']);
    await expect(tool.propose(context,input)).rejects.toThrow('customer_exists');
    const replay=(event:string,name:string)=>db.asUser(company.as('owner'),q=>
      q('SELECT app.create_customer_once($1,$2,photo_path,$3::jsonb) AS id FROM customers WHERE id=$4',
        [event,name,'{}',resultRefs[0]!.id]));
    const event=deriveOpEventId(id,0);
    expect(await replay(event,input.name)).toEqual([{id:resultRefs[0]!.id}]);
    await expect(replay(event,'Altéré')).rejects.toThrow('invalid_event');
    await expect(replay(randomUUID(),input.name)).rejects.toThrow('duplicate_partner');
  });

  it('checks canonical names at preview and under the write lock without banning legacy namesakes', async()=>{
    const {tools}=fixture();
    const create=(id:string|null,name:string)=>db.asUser(company.as('owner'),q=>
      q("SELECT app.create_customer_once($1,$2,$3,'{}'::jsonb) AS id",[id,name,'file:'+randomUUID()]));
    await create(null,'Cafe\u0301 Vert');
    await expect(tools.createCustomer.propose(context,{name:'Café Vert'})).rejects.toThrow('customer_exists');
    await expect(create(randomUUID(),'Café Vert')).rejects.toThrow('duplicate_partner');
    await create(null,'Café Vert');
    // two namesakes made by hand: the name exists, it is not "ambiguous"
    await expect(tools.createCustomer.propose(context,{name:'Café Vert'})).rejects.toThrow('customer_exists');
  });

  it('creates a customer whose name is only a part of another one, once (1603)', async()=>{
    const {tools,approve,commit,writes}=fixture();
    const tool=tools.createCustomer;
    await db.asUser(company.as('owner'),q=>q("SELECT app.create_customer('Omar Tazi','placeholder:web','{}'::jsonb)"));
    const input={name:'Omar'};
    const list=REGISTRY.get('customers.list')!;
    const search={field:'name',text:input.name};
    expect(await runOp(exec,list,'owner',customersList.input.parse({search}))).toMatchObject({total:1});
    expect(await runOp(exec,list,'owner',customersList.input.parse({search,exactName:true}))).toMatchObject({total:0});
    expect(await runOp(exec,list,'owner',customersList.input.parse({search:{field:'name',text:' OMÁR tazi '},exactName:true}))).toMatchObject({total:1});
    const proposed=await tool.propose(context,input);
    const id=randomUUID();
    const row={...proposed,input,tool:tool.name,ops:tool.ops,clientEventId:id,lang:'fr' as const};
    approve(row);
    const {resultRefs}=await commit(ctx=>tool.commit(ctx,input,id));
    expect(resultRefs).toEqual([{type:'customer',id:expect.any(String)}]);
    // a second approval of the same name writes nothing
    const other=randomUUID();
    approve({...row,clientEventId:other});
    await expect(commit(ctx=>tool.commit(ctx,input,other))).rejects.toThrow('stale_proposal');
    await expect(tool.propose(context,{name:'omar'})).rejects.toThrow('customer_exists');
    expect(writes).toEqual(['customers.create']);
    expect(await db.asUser(company.as('owner'),q=>q("SELECT name FROM customers WHERE name LIKE 'Omar%' ORDER BY name"))).toEqual([{name:'Omar'},{name:'Omar Tazi'}]);
  });

  it('checks stored preview, source fingerprint and server pricing before the quote write', async()=>{
    const {tools,writes,approve,commit}=fixture();
    const tool=tools.createQuote;
    const input={customerId:company.p.customer,lines:[{item:'Chaise',quantity:2}]};
    const proposal=await tool.propose(context,input);
    expect(proposal.preview.amounts.map(a=>a.centimes)).toEqual([300000,60000,360000]);
    const id=randomUUID();
    const row={...proposal,input,tool:tool.name,ops:tool.ops,clientEventId:id,lang:'fr' as const};
    approve({...row,sourceDigest:'a'.repeat(64)});
    await expect(commit(ctx=>tool.commit(ctx,input,id))).rejects.toThrow('stale_proposal');
    approve({...row,preview:{...proposal.preview,amounts:[]}});
    await expect(commit(ctx=>tool.commit(ctx,input,id))).rejects.toThrow('stale_proposal');
    expect(writes).toEqual([]);
    approve(row);
    await expect(commit(ctx=>tool.commit(ctx,{...input,customerId:randomUUID()},id))).rejects.toThrow('approval_required');
    const quote=await commit(ctx=>tool.commit(ctx,input,id));
    const quoteId=quote.resultRefs[0]!.id;
    // A lost response may cause B4 to resume the same stored action.
    approve(row);
    expect(await commit(ctx=>tool.commit(ctx,input,id))).toEqual(quote);
    const events = await db.asAdmin(q=>q('SELECT count(*)::int AS n FROM quotes WHERE customer_id=$1',[input.customerId]));
    expect(events).toEqual([{n:1}]);
    const confirm=tools.acceptQuote;
    const confirmation=await confirm.propose(context,{quoteId});
    expect(confirmation.preview.records.map(r=>r.type)).toEqual(['quote','sales_order']);
    expect(confirmation.preview.amounts[0]?.centimes).toBe(360000);
    const confirmKey=randomUUID();
    const binding={...confirmation,input:{quoteId},tool:confirm.name,ops:confirm.ops,clientEventId:confirmKey,lang:'fr' as const};
    approve(binding);
    await expect(commit(ctx=>confirm.commit(ctx,{quoteId:randomUUID()},confirmKey))).rejects.toThrow('approval_required');
    approve(binding);
    const order=await commit(ctx=>confirm.commit(ctx,{quoteId},confirmKey));
    expect(order.resultRefs[0]?.type).toBe('sales_order');
    const orderId=order.resultRefs[0]!.id;
    await expect(confirm.propose(context,{quoteId})).rejects.toThrow('invalid_transition');
    const invoice=tools.draftInvoice;
    const draft=await invoice.propose(context,{orderId});
    expect(draft.preview.amounts.at(-1)?.centimes).toBe(360000);
    expect(writes).toEqual(['quotes.create','quotes.create','quotes.confirm']);
    const draftKey=randomUUID();
    approve({...draft,input:{orderId},tool:invoice.name,ops:invoice.ops,clientEventId:draftKey,lang:'fr'});
    const created=await commit(ctx=>invoice.commit(ctx,{orderId},draftKey));
    expect(created.resultRefs[0]?.type).toBe('invoice');
    expect(writes).toEqual(['quotes.create','quotes.create','quotes.confirm','invoices.create']);
    const rows=await db.asAdmin(q=>q('SELECT status, number, ttc_centimes::int AS total FROM invoices WHERE sales_order_id=$1',[orderId]));
    expect(rows).toEqual([{status:'draft',number:null,total:360000}]);
  });
});
