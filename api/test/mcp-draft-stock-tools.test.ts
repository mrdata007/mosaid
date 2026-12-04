// 1310: the four stock / filing / partner draft tools through /mcp (PGlite; Postgres 16 with TEST_DATABASE_URL).
//   - creer_reception_brouillon: a draft receipt (no number), no stock movement;
//   - creer_transfert_brouillon: an ai_drafts transfer, no stock movement until a person validates (stock.post + PIN);
//   - proposer_classement_document: a filing proposal; nothing moves until a person accepts; HR wall (RH tree,
//     identity paper, HR-routed inbox document, RH target) -> refused, nothing created;
//   - creer_fiche_partenaire_brouillon: a partner proposal; a duplicate ICE -> refused with the existing record named;
//   - each: idempotent by reference (3 calls = 1 draft), "Brouillons autorisés" off -> 403, a role without the
//     codes -> French refusal, nothing created.
import { createHash, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, type SeededCatalog, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../../db/src/testing.js';
import { makePinHasher } from '../src/auth/pin.js';
import type { McpConfig } from '../src/config.js';
import type { DbPool } from '../src/db.js';
import { buildServer } from '../src/server.js';
import { countingHasher, ownerPhone, PEPPER, post, type Phone } from './auth-helpers.js';
import { poolFor, testConfig } from './helpers.js';
import { Browser, link, MCP, modern, ORIGIN, toolText, type RpcRes } from './mcp-helpers.js';

let t: TestDb;
let A: SeededCompany;
let C: SeededCatalog;
let pool: DbPool;
let app: FastifyInstance;
let owner: Phone;
let draftToken = '';
let ventesToken = '';
const PIN = '483920';
const VENTES_PIN = '615284';
const pins = countingHasher(makePinHasher(PEPPER, { cost: 1024 }));

function makeApp(mcp: McpConfig): FastifyInstance {
  return buildServer({ db: pool, config: testConfig({ logLevel: 'silent', pinPepper: PEPPER, mcp }), pins, logStream: new Writable({ write: (_c, _e, cb) => cb() }) });
}

async function signedIn(userId: string, pin: string, choose: boolean): Promise<Browser> {
  const r = await post(app, '/v1/auth/enrolments', { forUserId: userId, isShop: false, label: 'PC' }, owner.token);
  expect(r.status).toBe(200);
  const b = new Browser(() => app);
  expect((await b.post('/v1/web/enrol', { code: String(r.body.code) })).status).toBe(200);
  if (choose) expect((await b.post('/v1/web/pin', { pin })).status).toBe(200);
  expect((await b.post('/v1/web/login', { pin })).status).toBe(200);
  return b;
}

const stepUp = async () => expect((await post(app, '/v1/auth/step-up', { pin: PIN }, owner.token)).status).toBe(200);
const ownerOp = (name: string, payload: object) => post(app, `/v1/op/${name}`, payload, owner.token);
const setDrafts = async (allowed: boolean) => {
  await stepUp();
  expect((await ownerOp('company.set_ai_drafts', { allowed })).status).toBe(200);
};
const count = async (table: string, where = '') =>
  (await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE company_id = $1 ${where}`, [A.companyId])))[0]!.n;
const counts = async () => ({
  receipts: await count('receipts'),
  drafts: await count('ai_drafts'),
  moves: await count('stock_movements'),
  customers: await count('customers'),
});
const auditOf = async (tool: string) =>
  t.asAdmin((q) =>
    q<{ result: string; created_id: string | null; ops: string[] }>(
      `SELECT result, created_id::text AS created_id, ops FROM ai_tool_calls WHERE company_id = $1 AND tool = $2 ORDER BY id`,
      [A.companyId, tool],
    ),
  );
const call = (token: string, name: string, args: Record<string, unknown>) => modern(app, token, 'tools/call', { name, arguments: args });
const idOf = (r: RpcRes): string => String((toolText(r).structured as { id: string }).id);

// Drive documents made by the owner through the real functions (as mcp-rh-drive.test.ts).
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const ownerCtx = (): UserCtx => ({ userId: A.userIds.owner, companyId: A.companyId });
async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  return (await t.asUser(ownerCtx(), (q) => q<{ v: T }>(sql, params)))[0]!.v;
}
const systemFolder = async (key: string) =>
  (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM drive_folders WHERE company_id = $1 AND system_key = $2', [A.companyId, key])))[0]!.id;
async function newDoc(folder: string, name: string, docType: string | null = null): Promise<string> {
  const file = randomUUID();
  const key = await one<string>('SELECT key_id::text AS v FROM app.drive_upload_key(gen_random_uuid(), $1)', [`k1:${'A'.repeat(80)}`]);
  await one(`SELECT app.register_file($1, 'drive', 'application/pdf', 1000, $2, 'aesgcm-v1', $3)::text AS v`, [file, sha(file), key]);
  return one<string>('SELECT app.drive_create_document_once($1, $2, $3, $4, NULL, NULL, $5, NULL, NULL)::text AS v', [randomUUID(), folder, name, file, docType]);
}
const newFolder = (name: string, parent: string | null = null) =>
  one<string>(`SELECT app.drive_save_folder_once(gen_random_uuid(), NULL, $1, $2, '', 0)::text AS v`, [parent, name]);

let achatsFolder = '';
let archiveFolder = '';

const receiptArgs = (ref: string) => ({ lignes: [{ articleId: C.wood, quantite: 4 }], reference: ref });
const transferArgs = (ref: string) => ({ depuisMagasinId: C.warehouse, versMagasinId: C.vehicle, lignes: [{ articleId: C.wood, quantite: 3 }], reference: ref });
let filingDoc = '';
const filingArgs = (ref: string) => ({ documentId: filingDoc, dossierId: archiveFolder, reference: ref });
const partnerArgs = (ref: string) => ({ type: 'client', nom: `Client ${ref}`, ville: 'Rabat', reference: ref });

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier Stock IA');
  C = await seedCatalog(t, A.companyId);
  pool = poolFor(t, 4);
  app = makeApp(MCP);
  await app.ready();
  owner = await ownerPhone(t, app, A.companyId, A.userIds.owner, PIN);
  await stepUp();
  expect((await ownerOp('company.set_ai_connectors', { allowed: true, vendors: ['claude'], consentVersion: 'v1' })).status).toBe(200);
  await setDrafts(true);
  // Opening stock: 10 wood in the warehouse (the transfer's source).
  expect((await ownerOp('stock.post', { clientEventId: randomUUID(), itemId: C.wood, locationId: C.warehouse, type: 'opening', qtyBase: 10, totalValueCentimes: 10_000 })).status).toBe(200);
  achatsFolder = await systemFolder('achats');
  archiveFolder = await newFolder('Archives 2026', achatsFolder);
  filingDoc = await newDoc(achatsFolder, 'Facture fournisseur scannée');
  const ownerBrowser = await signedIn(A.userIds.owner, PIN, false);
  const drafts = await link(app, ownerBrowser, { pin: PIN, drafts: true });
  draftToken = drafts.access;
  await t.asAdmin((q) =>
    q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'connectors.link') ON CONFLICT DO NOTHING`, [A.companyId, A.roleIds.ventes]),
  );
  ventesToken = (await link(app, await signedIn(A.userIds.ventes, VENTES_PIN, true), { pin: VENTES_PIN, drafts: true })).access;
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('each tool makes its draft, nothing posted or moved', () => {
  it('creer_reception_brouillon: a draft receipt without number; no stock movement; audit with created_id', async () => {
    const before = await counts();
    const r = await call(draftToken, 'creer_reception_brouillon', receiptArgs('make-1'));
    const out = toolText(r);
    expect(out.isError, out.text).toBe(false);
    const id = idOf(r);
    expect(out.text).toContain('Réception brouillon créée');
    expect(out.text).toContain(`${ORIGIN}/a/achats/receptions/${id}`);
    const g = (await ownerOp('receipts.get', { receiptId: id })).body.data as { status: string; number: number | null };
    expect(g).toMatchObject({ status: 'draft', number: null });
    const after = await counts();
    expect([after.receipts - before.receipts, after.moves - before.moves]).toEqual([1, 0]);
    expect((await auditOf('creer_reception_brouillon')).at(-1)).toEqual({ result: 'ok', created_id: id, ops: ['receipts.draft', 'receipts.get'] });
  });

  it('creer_transfert_brouillon: a proposal, no stock moves; a person validates it with the PIN and only then stock moves', async () => {
    const before = await counts();
    const r = await call(draftToken, 'creer_transfert_brouillon', transferArgs('make-1'));
    const out = toolText(r);
    expect(out.isError, out.text).toBe(false);
    const id = idOf(r);
    expect(out.text).toContain('Transfert brouillon créé');
    expect(out.text).toContain(`${ORIGIN}/a/inbox/propositions-ia`);
    const mid = await counts();
    expect([mid.drafts - before.drafts, mid.moves - before.moves]).toEqual([1, 0]);
    const d = (await ownerOp('ai_drafts.get', { id })).body.data as { kind: string; status: string; transfer: { lines: unknown[] } };
    expect(d).toMatchObject({ kind: 'transfer', status: 'proposed', transfer: { lines: [{ itemId: C.wood, qtyBase: '3' }] } });
    // The human side: stock.post + PIN.
    await stepUp();
    const ok = await ownerOp('ai_drafts.accept_transfer', { clientEventId: randomUUID(), id });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await counts()).moves - mid.moves).toBe(2);
    expect(((await ownerOp('ai_drafts.get', { id })).body.data as { status: string }).status).toBe('accepted');
    // Decided once: again -> already_decided.
    expect((await ownerOp('ai_drafts.accept_transfer', { clientEventId: randomUUID(), id })).body.code).toBe('already_decided');
  });

  it('proposer_classement_document: a proposal; the document moves only when a person accepts', async () => {
    const r = await call(draftToken, 'proposer_classement_document', filingArgs('make-1'));
    const out = toolText(r);
    expect(out.isError, out.text).toBe(false);
    const id = idOf(r);
    expect(out.text).toContain('Proposition de classement créée pour « Facture fournisseur scannée »');
    expect(out.text).toContain('dossier « Archives 2026 »');
    const folderOf = async () => (await t.asAdmin((q) => q<{ f: string }>('SELECT folder_id::text AS f FROM drive_documents WHERE id = $1', [filingDoc])))[0]!.f;
    expect(await folderOf()).toBe(achatsFolder);
    const ok = await ownerOp('ai_drafts.accept', { id });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(await folderOf()).toBe(archiveFolder);
  });

  it('proposer_classement_document with a link: an allowed record type is linked on accept; the types a document cannot be linked to are refused at create', async () => {
    const doc = await newDoc(achatsFolder, 'Bon de commande client');
    const customerId = String(((await ownerOp('customers.create', { name: 'Client lien', legal: { city: 'Rabat' } })).body.data as { id: string }).id);
    const r = await call(draftToken, 'proposer_classement_document', { documentId: doc, lien: { type: 'customer', id: customerId }, reference: 'link-ok' });
    const out = toolText(r);
    expect(out.isError, out.text).toBe(false);
    expect(out.text).toContain('lien vers une fiche');
    expect((await ownerOp('ai_drafts.accept', { id: idOf(r) })).status).toBe(200);
    const linked = (await t.asAdmin((q) => q<{ lt: string; li: string }>('SELECT linked_type::text AS lt, linked_id::text AS li FROM drive_documents WHERE id = $1', [doc])))[0]!;
    expect(linked).toEqual({ lt: 'customer', li: customerId });
    // Refused at create, as app._drive_check_link (0455) refuses them on accept: nothing is written.
    const doc2 = await newDoc(achatsFolder, 'Note interne');
    const before = await counts();
    for (const recordType of ['project_task', 'opportunity']) {
      const res = await ownerOp('ai_drafts.filing_propose', { clientEventId: randomUUID(), documentId: doc2, link: { recordType, recordId: randomUUID() } });
      expect([recordType, res.status, res.body.code]).toEqual([recordType, 400, 'invalid_event']);
    }
    for (const recordType of ['public_contract', 'decompte', 'inbox_item', 'drive_document']) {
      await expect(
        one(`SELECT app.ai_draft_filing_propose(gen_random_uuid(), $1, NULL, '{}'::uuid[], $2::app.chatter_record_type, gen_random_uuid(), NULL)::text AS v`, [doc2, recordType]),
      ).rejects.toThrow('invalid_event');
    }
    expect(await counts()).toEqual(before);
  });

  it('a filing proposal names its target folder only for a viewer who may open that folder', async () => {
    const restricted = await newFolder('Direction confidentiel', achatsFolder);
    const doc = await newDoc(achatsFolder, 'Devis fournisseur');
    const id = String(((await ownerOp('ai_drafts.filing_propose', { clientEventId: randomUUID(), documentId: doc, folderId: restricted })).body.data as { id: string }).id);
    // achats keeps Achats but not the restricted folder (its rules let only ventes in).
    await t.asUser(ownerCtx(), (q) => q(`SELECT app.drive_set_folder_access($1, $2::jsonb)`, [restricted, JSON.stringify([{ role_id: A.roleIds.ventes, level: 'read' }])]));
    expect(await one<string>(`SELECT app.drive_level($1) AS v`, [achatsFolder])).not.toBe('none');
    const achats: UserCtx = { userId: A.userIds.achats, companyId: A.companyId };
    const seen = (await t.asUser(achats, (q) => q<{ v: { filing: { documentId: string; folderId: string | null; folderName: string | null } } | null }>(`SELECT app.ai_draft_get($1) AS v`, [id])))[0]!.v;
    expect(seen?.filing).toMatchObject({ documentId: doc, folderId: null, folderName: null });
    const ownerSees = (await ownerOp('ai_drafts.get', { id })).body.data as { filing: { folderName: string } };
    expect(ownerSees.filing.folderName).toBe('Direction confidentiel');
  });

  it('creer_fiche_partenaire_brouillon: a proposal; the client exists only after a person accepts', async () => {
    const before = await counts();
    const r = await call(draftToken, 'creer_fiche_partenaire_brouillon', { ...partnerArgs('make-1'), ice: '001234567000089' });
    const out = toolText(r);
    expect(out.isError, out.text).toBe(false);
    const id = idOf(r);
    expect(out.text).toContain('Proposition de fiche client créée : « Client make-1 », ICE 001234567000089, Rabat');
    expect((await counts()).customers).toBe(before.customers);
    const ok = await ownerOp('ai_drafts.accept', { id });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const customerId = (ok.body.data as { resultId: string }).resultId;
    expect(((await ownerOp('customers.get', { customerId })).body.data as { ice: string }).ice).toBe('001234567000089');
  });
});

describe('duplicates and the HR wall', () => {
  it('a duplicate ICE is refused with the existing record named; nothing created', async () => {
    const before = await counts();
    const out = toolText(await call(draftToken, 'creer_fiche_partenaire_brouillon', { ...partnerArgs('dup'), ice: '001 234 567 000 089' }));
    expect(out.isError).toBe(true);
    expect(out.text).toContain('Une fiche avec cet ICE existe déjà : « Client make-1 »');
    expect(out.text).toContain(`${ORIGIN}/a/ventes/clients/`);
    expect(await counts()).toEqual(before);
    // A waiting proposal with that ICE blocks a second one too (database lock).
    const first = toolText(await call(draftToken, 'creer_fiche_partenaire_brouillon', { ...partnerArgs('wait-1'), type: 'fournisseur', ice: '002345678000077' }));
    expect(first.isError, first.text).toBe(false);
    const second = toolText(await call(draftToken, 'creer_fiche_partenaire_brouillon', { ...partnerArgs('wait-2'), type: 'fournisseur', ice: '002345678000077' }));
    expect(second.isError).toBe(true);
    expect(second.text).toContain('Une fiche avec cet ICE existe déjà');
  });

  it('HR wall: a document in RH, an identity paper, an HR-routed inbox document or an RH target -> refused, nothing created', async () => {
    const rh = await systemFolder('rh');
    const rhDoc = await newDoc(rh, 'Contrat de travail');
    const cin = await newDoc(achatsFolder, 'Copie CIN', 'cin');
    const routed = await newDoc(achatsFolder, 'Fiche de paie scannée');
    await t.asAdmin((q) =>
      q(`INSERT INTO inbox_items (company_id, sender_user_id, client_event_id, status, check_reason, hr_gate, hr_drive_document_id) VALUES ($1, $2, $3, 'not_read', 'hr_routed', 'hr', $4)`, [
        A.companyId,
        A.userIds.owner,
        randomUUID(),
        routed,
      ]),
    );
    const before = await counts();
    for (const [what, args] of [
      ['rh', { documentId: rhDoc, dossierId: archiveFolder }],
      ['cin', { documentId: cin, dossierId: archiveFolder }],
      ['inbox-hr', { documentId: routed, dossierId: archiveFolder }],
      ['rh-target', { documentId: filingDoc, dossierId: rh }],
    ] as const) {
      const out = toolText(await call(draftToken, 'proposer_classement_document', { ...args, reference: `hr-${what}` }));
      expect([what, out.isError]).toEqual([what, true]);
      expect(out.text).not.toContain('Contrat');
      expect(out.text).not.toContain('CIN');
      expect(out.text).not.toContain('paie');
    }
    expect(await counts()).toEqual(before);
    // The list a person sees never names them either.
    const list = (await ownerOp('ai_drafts.list', {})).body.data as { filing: { documentId: string } | null }[];
    expect(list.filter((d) => d.filing && [rhDoc, cin, routed].includes(d.filing.documentId))).toEqual([]);
  });
});

describe('site stores and crash replay', () => {
  it('a transfer proposal touching a site store hidden from the viewer is never listed, read or decided by them (as the stock screens)', async () => {
    const site = async (name: string) => {
      const id = String(((await ownerOp('chantiers.create', { clientEventId: randomUUID(), name, siteMode: 'suivi', lots: [] })).body.data as { id: string }).id);
      const store = String(((await ownerOp('chantiers.get', { projectId: id })).body.data as { siteLocationId: string }).siteLocationId);
      return { id, store };
    };
    const a = await site('Villa Anfa');
    const b = await site('Pont Sebou');
    expect((await ownerOp('chantiers.set_members', { projectId: a.id, members: [{ userId: A.userIds.chef_chantier, role: 'chef' }] })).status).toBe(200);
    const draftTo = async (store: string) =>
      String(((await ownerOp('ai_drafts.transfer_create', { clientEventId: randomUUID(), fromLocationId: C.warehouse, toLocationId: store, lines: [{ itemId: C.wood, qtyBase: 1 }] })).body.data as { id: string }).id);
    const toA = await draftTo(a.store);
    const toB = await draftTo(b.store);
    const chief: UserCtx = { userId: A.userIds.chef_chantier, companyId: A.companyId };
    const asChief = async <T,>(sql: string, params: unknown[]) => (await t.asUser(chief, (q) => q<{ v: T }>(sql, params)))[0]!.v;
    const listed = (await asChief<{ id: string }[]>(`SELECT app.ai_drafts_list('proposed') AS v`, [])).map((d) => d.id);
    expect([listed.includes(toA), listed.includes(toB)]).toEqual([true, false]);
    expect(await asChief(`SELECT app.ai_draft_get($1) AS v`, [toB])).toBeNull();
    await expect(asChief(`SELECT app.ai_draft_reject($1, NULL) AS v`, [toB])).rejects.toThrow('not_found');
    await expect(asChief(`SELECT app.ai_draft_transfer_create(gen_random_uuid(), $1, $2, $3::jsonb, NULL) AS v`, [C.warehouse, b.store, JSON.stringify([{ item_id: C.wood, qty_base: 1 }])])).rejects.toThrow('not_found');
    // The owner (not site-scoped) still sees both.
    const ownerList = ((await ownerOp('ai_drafts.list', {})).body.data as { id: string }[]).map((d) => d.id);
    expect([ownerList.includes(toA), ownerList.includes(toB)]).toEqual([true, true]);
  });

  it('a partner proposal without ICE: the API dies after the commit (claim left pending), a retry after 2 minutes gets the same proposal back', async () => {
    const args = { type: 'client', nom: 'Particulier sans ICE', ville: 'Fès', reference: 'crash-no-ice' };
    const before = await counts();
    const first = toolText(await call(draftToken, 'creer_fiche_partenaire_brouillon', args));
    expect(first.isError, first.text).toBe(false);
    const id = String((first.structured as { id: string }).id);
    await t.asAdmin((q) => q(`ALTER TABLE ai_tool_calls DISABLE TRIGGER ai_tool_calls_guard`));
    try {
      await t.asAdmin((q) =>
        q(
          `UPDATE ai_tool_calls SET result = 'pending', created_id = NULL, finished_at = NULL, at = at - interval '3 minutes'
            WHERE company_id = $1 AND tool = 'creer_fiche_partenaire_brouillon' AND draft_key IS NOT NULL AND created_id = $2`,
          [A.companyId, id],
        ),
      );
    } finally {
      await t.asAdmin((q) => q(`ALTER TABLE ai_tool_calls ENABLE TRIGGER ai_tool_calls_guard`));
    }
    const retry = toolText(await call(draftToken, 'creer_fiche_partenaire_brouillon', args));
    expect(retry.isError, retry.text).toBe(false);
    expect((retry.structured as { id: string }).id).toBe(id);
    expect((await counts()).drafts - before.drafts).toBe(1);
  });
});

describe('idempotent by reference', () => {
  const TOOLS: [string, (ref: string) => Record<string, unknown>, keyof Awaited<ReturnType<typeof counts>>][] = [
    ['creer_reception_brouillon', receiptArgs, 'receipts'],
    ['creer_transfert_brouillon', transferArgs, 'drafts'],
    ['proposer_classement_document', filingArgs, 'drafts'],
    ['creer_fiche_partenaire_brouillon', (ref) => ({ ...partnerArgs(ref), ice: '003456789000065' }), 'drafts'],
  ];

  it('the same call 3 times = one draft (each tool), no stock movement; another reference = a second draft', async () => {
    for (const [tool, args, table] of TOOLS) {
      const before = await counts();
      const ids: string[] = [];
      for (let i = 0; i < 3; i++) {
        const out = toolText(await call(draftToken, tool, args('retry-3')));
        expect([tool, i, out.isError, out.text]).toEqual([tool, i, false, out.text]);
        ids.push(String((out.structured as { id: string }).id));
        if (i > 0) expect(out.text).toContain('existe déjà');
      }
      expect([tool, new Set(ids).size]).toEqual([tool, 1]);
      const after = await counts();
      expect([tool, after[table] - before[table], after.moves - before.moves]).toEqual([tool, 1, 0]);
      expect((await auditOf(tool)).slice(-3).map((a) => [a.result, a.created_id])).toEqual([0, 1, 2].map(() => ['ok', ids[0]]));
    }
    // Another reference: a second draft (the partner tool would hit its own waiting ICE: not here).
    for (const [tool, args, table] of TOOLS.slice(0, 3)) {
      const before = await counts();
      const a = idOf(await call(draftToken, tool, args('ref-A')));
      const b = idOf(await call(draftToken, tool, args('ref-B')));
      expect([tool, a === b, (await counts())[table] - before[table]]).toEqual([tool, false, 2]);
    }
  });
});

describe('switch and rights', () => {
  it('"Brouillons autorisés" off -> 403 insufficient_scope for each tool, nothing created; back on -> works', async () => {
    await setDrafts(false);
    try {
      const before = await counts();
      for (const [tool, args] of [
        ['creer_reception_brouillon', receiptArgs('switch')],
        ['creer_transfert_brouillon', transferArgs('switch')],
        ['proposer_classement_document', filingArgs('switch')],
        ['creer_fiche_partenaire_brouillon', partnerArgs('switch')],
      ] as const) {
        const r = await call(draftToken, tool, args);
        expect([tool, r.status]).toEqual([tool, 403]);
        expect(String(r.headers['www-authenticate'])).toContain('error="insufficient_scope"');
      }
      expect(await counts()).toEqual(before);
    } finally {
      await setDrafts(true);
    }
    expect(toolText(await call(draftToken, 'creer_transfert_brouillon', transferArgs('switch'))).isError).toBe(false);
  });

  it('a role without the codes (ventes: no purchases.draft) -> French refusal for the receipt and the transfer, nothing created', async () => {
    const before = await counts();
    for (const [tool, args] of [
      ['creer_reception_brouillon', receiptArgs('ventes')],
      ['creer_transfert_brouillon', transferArgs('ventes')],
    ] as const) {
      const out = toolText(await call(ventesToken, tool, args));
      expect([tool, out.isError, out.text]).toEqual([tool, true, 'Votre rôle dans Mosaid ne permet pas de préparer ce brouillon.']);
      expect((await auditOf(tool)).at(-1)).toMatchObject({ result: 'forbidden_role', created_id: null });
    }
    expect(await counts()).toEqual(before);
  });

  it('the AI connection can never decide: accept / reject ops are not mapped to any tool', async () => {
    const { TOOL_OPS } = await import('../src/mcp/tools.js');
    const mapped = new Set(Object.values(TOOL_OPS).flat());
    for (const op of ['ai_drafts.accept', 'ai_drafts.accept_transfer', 'ai_drafts.reject', 'receipts.post', 'receipts.update']) expect([op, mapped.has(op)]).toEqual([op, false]);
  });
});
