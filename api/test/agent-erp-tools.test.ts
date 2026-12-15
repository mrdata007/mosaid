import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isPlanReadOp } from '@erp/contract';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { salesTools, type SalesRuntime } from '../src/agent/tools/erp/index.js';
import { aiChannel } from '../src/ai/channel.js';
import { runBatch, type ExecDeps } from '../src/executor.js';
import { fakeSessions, poolFor } from './helpers.js';

type Approval = Parameters<Parameters<SalesRuntime['withApproval']>[3]>[1];
let db: TestDb;
let company: InvoicingCo;
let exec: ExecDeps;
const gate = {name:'agent.erp_test', shop:false, stepUp:false};
const context = {token:'owner', threadId:randomUUID(), lang:'fr' as const, signal:new AbortController().signal, aiChannel:true};
const person = {...context, aiChannel:false as const};

// A test substitute for the B2 locked approval callback. No production approval
// records, runtime state or server-side bypass are installed by the ERP package.
function fixture() {
  let approved: Approval | undefined;
  const writes: string[] = [];
  const runtime: SalesRuntime = {
    read: (ctx, work) => runBatch({...exec,aiChannel:true}, ctx.token, gate, {}, work,
      {commit:false,allowEntry: entry => isPlanReadOp(entry.op.name)}),
    async withApproval(ctx, name, id, work) {
      const row = approved;
      if (!row || name !== row.tool || id !== row.clientEventId) throw new Error('approval_required');
      const result = await runBatch(exec, ctx.token, gate, {}, tx => work(tx,row), {
        commit:true,requireFullPlan:true,allowEntry(entry) {
          if (!row.ops.includes(entry.op.name)) return false;
          if (!isPlanReadOp(entry.op.name)) writes.push(entry.op.name);
          return true;
        },
      });
      approved = undefined;
      return result;
    },
  };
  return {tools:salesTools(runtime),writes,approve(row:Approval){approved=row;}};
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
  it('never writes on propose, model path, missing approval or changed input', async()=>{
    const {tools:{createCustomer:tool},writes,approve}=fixture();
    const input={name:'Atelier Casa'};
    const id=randomUUID();
    const proposal=await tool.propose(context,input);
    expect(proposal.preview.diff[0]?.after).toBe(input.name);
    expect(proposal).not.toHaveProperty('payload');
    await expect(tool.commit(person,input,id)).rejects.toThrow('approval_required');
    approve({...proposal,tool:tool.name,ops:tool.ops,input,clientEventId:id,lang:'fr'});
    await expect(tool.commit(context,input,id)).rejects.toThrow('approval_required');
    await expect(aiChannel(()=>tool.commit(person,input,id))()).rejects.toThrow('approval_required');
    await expect(tool.commit(person,{name:'Other'},id)).rejects.toThrow('approval_required');
    expect(writes).toEqual([]);
    const result=await tool.commit(person,input,id);
    expect(result.resultRefs[0]).toMatchObject({type:'customer',id:expect.any(String)});
    await expect(tool.commit(person,input,id)).rejects.toThrow('approval_required');
    expect(writes).toEqual(['customers.create']);
  });

  it('checks stored preview, source fingerprint and server pricing before the quote write', async()=>{
    const {tools,writes,approve}=fixture();
    const tool=tools.createQuote;
    const input={customerId:company.p.customer,lines:[{item:'Chaise',quantity:2}]};
    const proposal=await tool.propose(context,input);
    expect(proposal.preview.amounts.map(a=>a.centimes)).toEqual([300000,60000,360000]);
    const id=randomUUID();
    const row={...proposal,input,tool:tool.name,ops:tool.ops,clientEventId:id,lang:'fr' as const};
    approve({...row,sourceDigest:'a'.repeat(64)});
    await expect(tool.commit(person,input,id)).rejects.toThrow('stale_proposal');
    approve({...row,preview:{...proposal.preview,amounts:[]}});
    await expect(tool.commit(person,input,id)).rejects.toThrow('stale_proposal');
    expect(writes).toEqual([]);
    approve(row);
    const quote=await tool.commit(person,input,id);
    const quoteId=quote.resultRefs[0]!.id;
    const accept=tools.acceptQuote;
    const conversion=await accept.propose({...context,lang:'ar'},{quoteId});
    expect(conversion.preview.title).toMatch(/[\u0600-\u06ff]/);
    expect(writes).toEqual(['quotes.create']);
    const orderKey=randomUUID();
    approve({...conversion,input:{quoteId},tool:accept.name,ops:accept.ops,clientEventId:orderKey,lang:'ar'});
    const order=await accept.commit(person,{quoteId},orderKey);
    const orderId=order.resultRefs.find(r=>r.type==='sales_order')!.id;
    const invoice=tools.draftInvoice;
    const draft=await invoice.propose(context,{orderId});
    expect(draft.preview.amounts.at(-1)?.centimes).toBe(360000);
    expect(writes).toEqual(['quotes.create','quotes.confirm']);
    const draftKey=randomUUID();
    approve({...draft,input:{orderId},tool:invoice.name,ops:invoice.ops,clientEventId:draftKey,lang:'fr'});
    const created=await invoice.commit(person,{orderId},draftKey);
    expect(created.resultRefs[0]?.type).toBe('invoice');
    expect(writes).toEqual(['quotes.create','quotes.confirm','invoices.create']);
    const rows=await db.asAdmin(q=>q('SELECT status, number, ttc_centimes::int AS total FROM invoices WHERE sales_order_id=$1',[orderId]));
    expect(rows).toEqual([{status:'draft',number:null,total:360000}]);
  });
});
