// The text chat's cards (margins, future cash, VAT): the model picks the card, the browser reads the figures.
//   - the answer names the card; nothing the model received or answered holds a figure of it
//   - offered only to a browser that asks; an older one gets the old answer shape, and a card's name is an unknown tool
//   - construction pack off: no chantier nor marché card
//   - the database still refuses the same figures to an AI session (finance-margins, cash-thirteen-weeks, tax-social tests)
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEXT_CHAT_NOTICE_VERSION, TextChatMessageAnswer, type TextChatCard } from '@erp/contract';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { FORBIDDEN_TOOL } from '../src/ai/router/router.js';
import { makePinHasher } from '../src/auth/pin.js';
import type { DbPool } from '../src/db.js';
import { buildServer } from '../src/server.js';
import { addCard, CARD_SHOWN, cardDeclarations, cardOf } from '../src/text-chat/cards.js';
import { fakeTextChatClient, type TextChatModelRequest } from '../src/text-chat/client.js';
import { textSystemPrompt } from '../src/text-chat/prompt.js';
import { TEXT_CHAT_MESSAGE_PATH } from '../src/text-chat/routes.js';
import { UNKNOWN_TOOL_SENTENCE } from '../src/voice-chat/tools.js';
import { codeFor, countingHasher, ownerPhone, PEPPER } from './auth-helpers.js';
import { poolFor, testConfig } from './helpers.js';
import { Browser, ORIGIN } from './mcp-helpers.js';

const PIN = '483920';

describe('cards', () => {
  it('names the subject the person asked about; refuses what is not a card or not valid', () => {
    expect(cardOf('afficher_marge', { sur: 'chantier', nom: ' Villa Anfa ' }, true)).toEqual({ kind: 'margins', scope: 'site', search: 'Villa Anfa' });
    expect(cardOf('afficher_marge', { sur: 'marche' }, true)).toEqual({ kind: 'margins', scope: 'contract', search: '' });
    expect(cardOf('afficher_marge', { sur: 'produit' }, false)).toEqual({ kind: 'margins', scope: 'product', search: '' });
    expect(cardOf('afficher_tresorerie_a_venir', {}, true)).toEqual({ kind: 'cash' });
    expect(cardOf('afficher_tva', null, true)).toEqual({ kind: 'vat' });
    for (const [name, args] of [['afficher_marge', {}], ['afficher_marge', { sur: 'prix' }], ['afficher_marge', { sur: 'produit', nom: 'x'.repeat(101) }], ['afficher_paie', {}], ['caisses', {}]] as const)
      expect(cardOf(name, args, true), name).toBeNull();
  });

  it('with the construction pack off, only products have a margin', () => {
    const subjects = (pack: boolean) => (cardDeclarations(pack)[0]!.parameters.properties as { sur: { enum: string[] } }).sur.enum;
    expect(subjects(true)).toEqual(['chantier', 'marche', 'produit']);
    expect(subjects(false)).toEqual(['produit']);
    expect(cardOf('afficher_marge', { sur: 'chantier' }, false)).toBeNull();
    expect(cardOf('afficher_marge', { sur: 'marche' }, false)).toBeNull();
  });

  it('never twice the same card, at most three; no name trips the pay guard; the rules are said only when cards are drawn', () => {
    const cards: TextChatCard[] = [];
    for (const search of ['a', 'a', 'b', 'c', 'd']) addCard(cards, { kind: 'margins', scope: 'site', search });
    expect(cards.map((c) => c.kind === 'margins' && c.search)).toEqual(['a', 'b', 'c']);
    for (const d of cardDeclarations(true)) expect(FORBIDDEN_TOOL.test(d.name), d.name).toBe(false);
    const prompt = { company: 'Atlas', language: 'fr', now: new Date('2026-12-31T12:00:00Z') } as const;
    expect(textSystemPrompt(prompt)).not.toContain('afficher_');
    expect(textSystemPrompt({ ...prompt, cards: true })).toContain('Tu ne vois JAMAIS les chiffres');
  });
});

describe('POST /v1/text-chat/message with cards', () => {
  let t: TestDb;
  let C: InvoicingCo;
  let pool: DbPool;
  let app: FastifyInstance;
  let web: Browser;
  let force: { name: string; args: Record<string, unknown> } | undefined;
  const seen: TextChatModelRequest[] = [];

  beforeAll(async () => {
    t = await createTestDb();
    C = await seedInvoicing(t, 'Atlas Cartes');
    pool = poolFor(t, 8);
    app = buildServer({
      db: pool,
      config: testConfig({ logLevel: 'silent', pinPepper: PEPPER, webOrigins: [ORIGIN], textChat: 'fake' }),
      pins: countingHasher(makePinHasher(PEPPER, { cost: 1024 })),
      textChatClient: {
        complete: (req, signal) => {
          seen.push(JSON.parse(JSON.stringify(req)) as TextChatModelRequest);
          return fakeTextChatClient(force ? { forceTool: force } : {}).complete(req, signal);
        },
      },
      textChatLimits: { turnLimits: { perMinute: 100, companyPerDay: 100 } },
    });
    await app.ready();
    const phone = await ownerPhone(t, app, C.co.companyId, C.co.userIds.owner, PIN);
    web = new Browser(() => app);
    await web.post('/v1/web/enrol', { code: await codeFor(app, phone.token!, C.co.userIds.owner) });
    await web.post('/v1/web/pin', { pin: PIN });
    await web.post('/v1/web/login', { pin: PIN });
    await web.post('/v1/auth/step-up', { pin: PIN });
    expect((await web.post('/v1/op/company.enable_text_chat', { noticeVersion: TEXT_CHAT_NOTICE_VERSION })).status).toBe(200);
  }, 600_000);
  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await t?.db.close();
  });

  async function ask(message: string, body: object = { cards: true }) {
    seen.length = 0;
    const r = await web.post(TEXT_CHAT_MESSAGE_PATH, { conversationId: '00000000-0000-4000-8000-000000000201', message, language: 'fr', ...body });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return TextChatMessageAnswer.parse(r.body);
  }

  it('answers with the card asked for, in French and in Arabic, and the model hears only that it is shown', async () => {
    const margin = await ask('Quelle est la marge du chantier « Villa Anfa » ?');
    expect(margin.cards).toEqual([{ kind: 'margins', scope: 'site', search: 'Villa Anfa' }]);
    expect(margin.reply).not.toMatch(/\d/);
    // the second round: the tool's whole answer is the fixed sentence
    expect(seen).toHaveLength(2);
    expect(seen[1]!.messages.at(-1)).toEqual({
      role: 'user',
      parts: [{ kind: 'functionResponse', result: { id: 'fake-margin', name: 'afficher_marge', response: { reponse: CARD_SHOWN } } }],
    });
    expect((await ask('Ma trésorerie à venir ?')).cards).toEqual([{ kind: 'cash' }]);
    expect((await ask('TVA à déclarer')).cards).toEqual([{ kind: 'vat' }]);
    expect((await ask('الخزينة المقبلة', { cards: true, language: 'ar' })).cards).toEqual([{ kind: 'cash' }]);
    // a card reads nothing here, so nothing is written in the journal of the AI's reads
    expect(await t.asAdmin((q) => q('SELECT 1 FROM ai_tool_calls WHERE company_id = $1', [C.co.companyId]))).toEqual([]);
  });

  it('a browser that does not draw cards is offered none, and a card name is then an unknown tool', async () => {
    const old = await ask('TVA à déclarer', {});
    expect(old).not.toHaveProperty('cards');
    expect(seen[0]!.tools.some((x) => x.name.startsWith('afficher_'))).toBe(false);
    force = { name: 'afficher_tva', args: {} };
    try {
      const forced = await ask('TVA', {});
      expect(forced).not.toHaveProperty('cards');
      expect(JSON.stringify(seen[1]!.messages.at(-1))).toContain(UNKNOWN_TOOL_SENTENCE);
    } finally {
      force = undefined;
    }
  });

  it('pack off: a chantier card is neither offered nor opened', async () => {
    await t.asAdmin((q) => q('UPDATE companies SET construction_pack = false WHERE id = $1', [C.co.companyId]));
    force = { name: 'afficher_marge', args: { sur: 'chantier', nom: 'Villa Anfa' } };
    try {
      expect(await ask('La marge ?')).not.toHaveProperty('cards');
      expect(seen[0]!.tools.find((x) => x.name === 'afficher_marge')!.parameters).toMatchObject({ properties: { sur: { enum: ['produit'] } } });
    } finally {
      force = undefined;
      await t.asAdmin((q) => q('UPDATE companies SET construction_pack = true WHERE id = $1', [C.co.companyId]));
    }
  });
});
