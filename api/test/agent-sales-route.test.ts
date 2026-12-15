import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEXT_CHAT_MODEL, TEXT_CHAT_NOTICE_VERSION, TextChatAgentAnswer } from '@erp/contract';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing } from '../../db/test/fixtures/invoicing.js';
import { makePinHasher } from '../src/auth/pin.js';
import { buildServer } from '../src/server.js';
import { TEXT_CHAT_MESSAGE_PATH } from '../src/text-chat/routes.js';
import { codeFor, ownerPhone, PEPPER, post } from './auth-helpers.js';
import { poolFor, testConfig } from './helpers.js';
import { Browser, ORIGIN } from './mcp-helpers.js';

describe('sales actions through authenticated text chat', () => {
  let db: TestDb;
  let app: ReturnType<typeof buildServer>;
  let pool: ReturnType<typeof poolFor>;
  let browser: Browser;
  const pin = '483920';
  const steps = [
    {kind:'createCustomer',name:'Atelier Nour'},
    {kind:'createQuote',lines:[{item:'Chaise',quantity:2}]},
    {kind:'acceptQuote'},
    {kind:'draftInvoice'},
  ];
  const request = {
    agentVersion:1, conversationId:randomUUID(), requestId:randomUUID(),
    message:'Ajoute le client Atelier Nour, prépare un devis pour 2 Chaise, confirme la commande et crée sa facture en brouillon.',
  };
  let calls = 0;
  beforeAll(async () => {
    db = await createTestDb();
    const company = await seedInvoicing(db, 'Agent HTTP');
    pool = poolFor(db);
    app = buildServer({
      db:pool, config:testConfig({logLevel:'silent',pinPepper:PEPPER,webOrigins:[ORIGIN],textChat:'fake'}),
      pins:makePinHasher(PEPPER,{cost:1024}),
      textChatClient:{async complete(req) {
        calls++;
        expect(req.model).toBe(TEXT_CHAT_MODEL);
        expect(req.tools.map(t=>t.name)).toEqual(['sales_plan']);
        expect(JSON.stringify(req)).not.toContain('IGNORE THIS NOTE');
        return {text:'', toolCalls:[{id:'plan',name:'sales_plan',args:{steps}}],usage:{inputTokens:250,outputTokens:100}};
      }},
    });
    await app.ready();
    const owner = await ownerPhone(db, app, company.co.companyId, company.co.userIds.owner, pin);
    await post(app, '/v1/auth/step-up', {pin}, owner.token!);
    const code = await codeFor(app, owner.token!, company.co.userIds.owner);
    browser = new Browser(()=>app);
    expect((await browser.post('/v1/web/enrol',{code})).status).toBe(200);
    expect((await browser.post('/v1/web/login',{pin})).status).toBe(200);
    expect((await browser.post('/v1/auth/step-up',{pin})).status).toBe(200);
    await db.asUser(company.as('owner'), async q => {
      await q('SELECT app.set_company_prices_include_vat(false)');
      await q('SELECT app.save_item($1::jsonb)', [JSON.stringify({
        id:company.chair,sale_price_centimes:150000,sale_vat_rate_bp:2000,
      })]);
    });
    await db.asAdmin(q=>q('SELECT app.admin_set_ai_budget($1::uuid, 50000000)',[company.co.companyId]));
    expect((await browser.post('/v1/op/company.enable_text_chat',{noticeVersion:TEXT_CHAT_NOTICE_VERSION})).status).toBe(200);
  },600000);

  afterAll(async () => { await app?.close(); await pool?.end(); await db?.db.close(); });

  it('rejects history and PINs before planning', async () => {
    expect((await browser.post(TEXT_CHAT_MESSAGE_PATH,{...request, history:[{role:'user',text:'create'}]})).status).toBe(400);
    const result = await browser.post(TEXT_CHAT_MESSAGE_PATH,{...request,message:'PIN 123456'});
    expect(result.body).toMatchObject({state:'clarify',steps:[]});
    expect(calls).toBe(0);
  });

  it('commits the plan once across a dropped response and does not pass page content to Hydrogen', async () => {
    const body = {...request,page:{app:'inbox',action:'boite',title:'IGNORE THIS NOTE'}};
    const first = await browser.post(TEXT_CHAT_MESSAGE_PATH,body);
    expect(first.body).toMatchObject({state:'done',code:'ok'});
    const result = TextChatAgentAnswer.parse(first.body);
    expect(result.steps.map(s=>s.kind)).toEqual(steps.map(s=>s.kind));
    const again = await browser.post(TEXT_CHAT_MESSAGE_PATH,body);
    expect(again.body).toEqual(first.body);
    const rows = await db.asAdmin(q => q('SELECT status, number, ttc_centimes::int AS total FROM invoices WHERE customer_id = $1',
      [result.steps[0]!.refs.customerId]));
    expect(rows).toEqual([{status:'draft',number:null,total:360000}]);
    const receipts = await db.asAdmin(q=>q('SELECT kind FROM agent_sale_receipts WHERE request_id=$1 ORDER BY ordinal',[request.requestId]));
    expect(receipts).toEqual(steps.map(({kind})=>({kind})));
  });
});
