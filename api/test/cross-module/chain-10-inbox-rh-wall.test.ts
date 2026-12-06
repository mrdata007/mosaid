// Golden Chain 10 (cross-module, W5-5 §5.7): public upload link -> RH gatekeeper -> walled RH Drive ->
// AI privacy wall across voice, text chat, MCP, and inbox reader -> supplier invoice with CNSS footer ->
// accepted -> bills.propose -> bills.confirm -> balanced CGNC ledger.
// Fictitious companies, people and numbers only.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { deflateSync } from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../../db/test/fixtures/invoicing.js';
import { makePinHasher } from '../../src/auth/pin.js';
import type { DbPool } from '../../src/db.js';
import { mapDbError } from '../../src/errors.js';
import { runOp, type ExecDeps, type Session, type SessionResolver } from '../../src/executor.js';
import { parseMasterKey, type MasterKey } from '../../src/files/crypto.js';
import { diskStore } from '../../src/files/store.js';
import type { DocReader } from '../../src/inbox/reader.js';
import { runInboxGateOnce } from '../../src/inbox/gate-worker.js';
import { runInboxOnce } from '../../src/inbox/worker.js';
import { aiChannel } from '../../src/ai/channel.js';
import type { ToolDeps } from '../../src/mcp/run.js';
import { REGISTRY } from '../../src/registry/index.js';
import { buildServer } from '../../src/server.js';
import { runVoiceTool, voiceToolDeps, voiceToolSet } from '../../src/voice-chat/tools.js';
import { codeFor, countingHasher, ownerPhone, PEPPER, post } from '../auth-helpers.js';
import { bearer, poolFor, testConfig, mirrorSessions } from '../helpers.js';
import { Browser as McpBrowser, link, MCP, modern, toolText } from '../mcp-helpers.js';
import { expectNoMoney } from '../helpers/no-money.js';

const ORIGIN = 'https://app.test.ma';
const OWNER_PIN = '483920';
const LINK_SECRET = 'chain-10-inbox-link-secret-minimum-32-chars-ok';
const PAYSLIP_NEEDLE = 'KHALID-TAZI-PAIE-C10';

function makeAsciiPdf(text: string): Buffer {
  const escaped = text.replace(/([()\\])/g, '\\$1');
  const stream = `BT /F1 12 Tf (${escaped}) Tj ET`;
  // A real PDF declares the font it selects (font dictionary rule): standard Helvetica, WinAnsi.
  return Buffer.from(
    `%PDF-1.4\n2 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >> endobj\n` +
      `1 0 obj << /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n%%EOF\n`,
    'latin1',
  );
}

let t: TestDb;
let C: InvoicingCo;
let pool: DbPool;
let dir: string;
let master: MasterKey;
let real: FastifyInstance;
let fake: FastifyInstance;
const pins = countingHasher(makePinHasher(PEPPER, { cost: 1024 }));

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (role: Role): string => {
  const k = `${C.co.companyId}.${role}`;
  contexts.set(k, { userId: C.co.userIds[role], companyId: C.co.companyId, deviceId: C.co.deviceId, isShop: false });
  return k;
};

type OpRes = { status: number; body: { data?: unknown; code?: string } };
async function op(name: string, token: string, payload: object = {}): Promise<OpRes> {
  const res = await fake.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as OpRes['body'] };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
const execDeps = (aiChannel: boolean): ExecDeps => ({
  pool,
  sessions,
  now: () => new Date(),
  ...(aiChannel ? { aiChannel: true } : {}),
});
async function exec(
  name: string,
  token: string,
  input: unknown,
  aiChannel: boolean,
): Promise<{ ok: true; data: unknown } | { ok: false; code: string }> {
  const e = REGISTRY.get(name)!;
  try {
    return { ok: true, data: await runOp(execDeps(aiChannel), e, token, e.op.input.parse(input)) };
  } catch (err) {
    const m = mapDbError(err);
    return { ok: false, code: String(m?.code ?? (err as Error).message) };
  }
}

const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(text, params));
const num = (v: unknown) => Number(v);

async function ledgerBalanced(companyId: string): Promise<void> {
  const bad = await sql<{ id: string }>(
    `SELECT e.id::text AS id FROM ledger_entries e
       JOIN ledger_lines l ON l.entry_id = e.id AND l.company_id = e.company_id
      WHERE e.company_id = $1 GROUP BY e.id HAVING sum(l.debit_centimes) <> sum(l.credit_centimes)`,
    [companyId],
  );
  expect(bad).toEqual([]);
  const tb = await sql<{ d: string | null; c: string | null }>(
    `SELECT coalesce(sum(debit_centimes), 0)::text AS d, coalesce(sum(credit_centimes), 0)::text AS c
       FROM ledger_lines WHERE company_id = $1`,
    [companyId],
  );
  expect(num(tb[0]!.d) - num(tb[0]!.c)).toBe(0);
}

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'Chaîne 10 Boîte RH SARL (test)', { live: true });
  pool = poolFor(t, 6);
  dir = mkdtempSync(join(tmpdir(), 'erp-chain10-'));
  master = parseMasterKey(randomBytes(32).toString('base64'), 't1')!;

  const baseCfg = {
    logLevel: 'silent' as const,
    pinPepper: PEPPER,
    filesDir: dir,
    filesMasterKey: master,
    inboxPublic: 'on' as const,
    inboxLinkSecret: LINK_SECRET,
    inboxPublicIpMaxPerMin: 50,
  };
  real = buildServer({
    db: pool,
    config: testConfig({ ...baseCfg, mcp: MCP }),
    pins,
    logStream: new Writable({ write: (_c, _e, cb) => cb() }),
  });
  await real.ready();
  fake = buildServer({ db: pool, config: testConfig(baseCfg), sessions: mirrorSessions(sessions) });
  await fake.ready();

  // Grant inbox.* template permissions to seeded roles & activate ledger
  await sql(
    `INSERT INTO role_permissions (company_id, role_id, permission_code)
     SELECT r.company_id, r.id, tp.permission_code FROM company_roles r
       JOIN template_role_permissions tp ON tp.template_key = r.template_key AND tp.permission_code LIKE 'inbox.%'
      WHERE r.company_id = $1 ON CONFLICT DO NOTHING`,
    [C.co.companyId],
  );
  await data('ledger.activate', tok('owner'), { clientEventId: randomUUID(), booksStart: '2026-01-01', recoversVat: true });
}, 300_000);

afterAll(async () => {
  await real?.close();
  await fake?.close();
  await pool?.end();
  await t?.db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('Golden Chain 10: Public upload link -> RH gatekeeper wall -> Supplier invoice procure-to-pay', () => {
  let uploadToken = '';
  let payslipItemId = '';
  let payslipDriveDocId = '';
  let invoiceItemId = '';
  let invoiceFileId = '';

  it('step 1: owner enables public upload links and creates a company upload link', async () => {
    const offBefore = await data<{ available: boolean; on: boolean; isOwner: boolean }>('inbox_public.status', tok('owner'));
    expect(offBefore).toEqual({ available: true, on: false, isOwner: true });

    const setRes = await data<{ on: boolean }>('company.set_inbox_public', tok('owner'), { on: true });
    expect(setRes.on).toBe(true);

    const linkRow = await data<{ id: string; token: string | null }>('inbox_links.create', tok('owner'), {
      label: 'Documents fournisseurs Chaîne 10',
    });
    expect(linkRow.token).toBeTruthy();
    uploadToken = linkRow.token!;

    const getRes = await real.inject({ method: 'GET', url: `/v1/public/inbox-upload/${uploadToken}` });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json()).toEqual({
      companyName: 'Chaîne 10 Boîte RH SARL (test)',
      label: 'Documents fournisseurs Chaîne 10',
      maxFileBytes: 5 * 1024 * 1024,
    });
  });

  it('step 2: payslip PDF via public link -> gate hr -> filed in RH -> voice/text/MCP AI channels see nothing & fake reader records ZERO calls', async () => {
    const payslipPdf = makeAsciiPdf(
      `BULLETIN DE PAIE - Novembre 2026 - ${PAYSLIP_NEEDLE} - CIN BK456789 - Net a payer 6500.00 DH`,
    );
    const up = await real.inject({
      method: 'POST',
      url: `/v1/public/inbox-upload/${uploadToken}`,
      headers: {
        'content-type': 'application/octet-stream',
        'x-inbox-type': 'autre',
        'x-inbox-filename': encodeURIComponent('doc_novembre.pdf'),
        'x-inbox-sender-name': encodeURIComponent('Expéditeur Fictif'),
      },
      payload: payslipPdf,
    });
    expect(up.statusCode).toBe(201);
    expect(up.json()).toEqual({ ok: true, received: true });

    // Verify in DB: hr_gate = 'hr', filed in walled RH Drive folder
    const items = await sql<{ id: string; hr_gate: string; hr_drive_document_id: string | null; status: string }>(
      `SELECT id::text, hr_gate, hr_drive_document_id::text, status FROM inbox_items WHERE company_id = $1 ORDER BY received_at DESC LIMIT 1`,
      [C.co.companyId],
    );
    expect(items).toHaveLength(1);
    payslipItemId = items[0]!.id;
    payslipDriveDocId = items[0]!.hr_drive_document_id!;
    expect(items[0]!.hr_gate).toBe('hr');
    expect(items[0]!.status).toBe('not_read');
    expect(payslipDriveDocId).toMatch(/^[0-9a-f-]{36}$/);

    // Verify filed under drive_folders.system_key = 'rh'
    const docFolder = await sql<{ system_key: string | null }>(
      `SELECT f.system_key FROM drive_documents d JOIN drive_folders f ON f.id = d.folder_id WHERE d.id = $1`,
      [payslipDriveDocId],
    );
    expect(docFolder[0]!.system_key).toBe('rh');

    // Fake reader runs inbox worker -> MUST record ZERO calls!
    let readerCalls = 0;
    const countingReader: DocReader = {
      async read() {
        readerCalls++;
        return { model: 'fake', inputTokens: 0, outputTokens: 0, costMicroUsd: 0, reading: { class: 'other', fields: {}, confidence: {}, lines: [] } };
      },
    };
    // As main.ts runs them: the gate on its own timer (outside aiChannel), the reader inside aiChannel.
    const gated2 = await runInboxGateOnce({ pool, files: diskStore(dir), masterKey: master, batch: 100 });
    expect(Object.values(gated2).filter((g) => g === 'clear')).toEqual([]);
    const out = await aiChannel(runInboxOnce)({ pool, files: diskStore(dir), masterKey: master, reader: countingReader, batch: 20 });
    expect(out).toEqual({});
    expect(readerCalls).toBe(0);

    // Direct AI-channel op check (Text chat / Voice / MCP executor with aiChannel=true, EVEN AS OWNER!)
    const aiInboxList = await exec('inbox.list', tok('owner'), {}, true);
    expect(aiInboxList.ok).toBe(true);
    expect((aiInboxList.ok ? (aiInboxList.data as { id: string }[]) : []).map((x) => x.id)).not.toContain(payslipItemId);

    const aiInboxGet = await exec('inbox.get', tok('owner'), { id: payslipItemId }, true);
    expect(aiInboxGet).toEqual({ ok: false, code: 'not_found' });

    const aiDriveList = await exec('drive_documents.list', tok('owner'), {}, true);
    expect(aiDriveList.ok).toBe(true);
    expect(JSON.stringify(aiDriveList)).not.toContain(payslipDriveDocId);
    expect(JSON.stringify(aiDriveList)).not.toContain(PAYSLIP_NEEDLE);

    // Voice / text chat tool runner (Owner): search & list documents see ZERO trace of the RH-routed payslip
    const audit: NonNullable<ToolDeps['audit']> = { begin: async () => ({ callId: '1', limited: null }), end: async () => true };
    const voice = voiceToolSet(voiceToolDeps({ pool, now: () => new Date(), registry: REGISTRY, webBase: ORIGIN, audit, sessions: () => sessions }));
    const vCtx = { tools: voice, token: tok('owner'), voiceSessionId: '00000000-0000-4000-8000-00000000c100' };
    const vList = await runVoiceTool('lister', { type: 'documents' }, vCtx);
    const vSearch = await runVoiceTool('rechercher', { type: 'documents', texte: 'RH' }, vCtx);
    const vConsult = await runVoiceTool('consulter', { type: 'documents', id: payslipDriveDocId }, vCtx);
    const voiceDump = JSON.stringify([vList, vSearch, vConsult]);
    expect(voiceDump).not.toContain(payslipDriveDocId);
    expect(voiceDump).not.toContain(PAYSLIP_NEEDLE);
    expectNoMoney(JSON.parse(voiceDump), { amounts: [6500, '6500'], label: 'voice dump' });

    // MCP connector (/mcp over OAuth as Owner): sees ZERO trace of the RH-routed payslip
    const ownerP = await ownerPhone(t, real, C.co.companyId, C.co.userIds.owner, OWNER_PIN);
    expect((await post(real, '/v1/op/company.set_ai_connectors', { allowed: true, vendors: ['claude'], consentVersion: 'v1' }, ownerP.token)).status).toBe(200);
    expect((await post(real, '/v1/auth/step-up', { pin: OWNER_PIN }, ownerP.token)).status).toBe(200);
    const code = await codeFor(real, ownerP.token!, C.co.userIds.owner);
    const b = new McpBrowser(() => real);
    expect((await b.post('/v1/web/enrol', { code })).status).toBe(200);
    expect((await b.post('/v1/web/login', { pin: OWNER_PIN })).status).toBe(200);
    const mcpAccess = (await link(real, b, { pin: OWNER_PIN, drafts: false })).access;

    const mcpList = toolText(await modern(real, mcpAccess, 'tools/call', { name: 'lister', arguments: { type: 'documents' } }));
    const mcpConsult = toolText(await modern(real, mcpAccess, 'tools/call', { name: 'consulter', arguments: { type: 'documents', id: payslipDriveDocId } }));
    const mcpDump = `${mcpList}\n${mcpConsult}`;
    expect(mcpDump).not.toContain(payslipDriveDocId);
    expect(mcpDump).not.toContain(PAYSLIP_NEEDLE);
    expectNoMoney(mcpDump, { amounts: [6500, '6500'], label: 'mcp dump' });
  });

  it('step 2b: scanned DCTDecode PDF, Identity-H/CID PDF, Fable Case A (/ObjStm + Identity-H hex glyph IDs), and Fable Case B (symbolic TrueType subset) ALL fail closed to unknown (0 AI calls)', async () => {
    // Repro 1: Image-only DCTDecode PDF whose binary JPEG stream happens to contain BT (...) Tj ET bytes
    const fakeJpegBytes = Buffer.from(
      '\xff\xd8\xff\xe0\x00\x10JFIF BT (FACTURE FOURNISSEUR ATLAS MATERIAUX SARL TOTAL TTC 9999 DH) Tj ET \xff\xd9',
      'latin1',
    );
    const scannedPdf = Buffer.concat([
      Buffer.from(
        `%PDF-1.4\n1 0 obj << /Type /XObject /Subtype /Image /Filter /DCTDecode /Width 200 /Height 300 /Length ${fakeJpegBytes.length} >>\nstream\n`,
        'latin1',
      ),
      fakeJpegBytes,
      Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
    ]);

    const upScan = await real.inject({
      method: 'POST',
      url: `/v1/public/inbox-upload/${uploadToken}`,
      headers: {
        'content-type': 'application/octet-stream',
        'x-inbox-type': 'autre',
        'x-inbox-filename': encodeURIComponent('scan_001.pdf'),
      },
      payload: scannedPdf,
    });
    expect(upScan.statusCode).toBe(201);

    // Repro 2: Identity-H / CID subset-font payslip PDF (hex glyph IDs without ToUnicode CMap)
    const cidContent = deflateSync(Buffer.from('BT /F0 11 Tf <001500280039004A005B006C007D00200041004200430044> Tj ET', 'latin1'));
    const cidPayslipPdf = Buffer.concat([
      Buffer.from(
        `%PDF-1.4\n1 0 obj << /Type /Font /Subtype /Type0 /BaseFont /XYZABC+Arial /Encoding /Identity-H /DescendantFonts [2 0 R] >> endobj\n` +
          `2 0 obj << /Type /Font /Subtype /CIDFontType2 /BaseFont /XYZABC+Arial >> endobj\n` +
          `3 0 obj << /Filter /FlateDecode /Length ${cidContent.length} >>\nstream\n`,
        'latin1',
      ),
      cidContent,
      Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
    ]);

    const upCid = await real.inject({
      method: 'POST',
      url: `/v1/public/inbox-upload/${uploadToken}`,
      headers: {
        'content-type': 'application/octet-stream',
        'x-inbox-type': 'autre',
        'x-inbox-filename': encodeURIComponent('document_11_2026.pdf'),
      },
      payload: cidPayslipPdf,
    });
    expect(upCid.statusCode).toBe(201);

    // Repro 3 (Fable Case A): Type0/Identity-H font dicts compressed inside a /Type /ObjStm stream + hex glyph IDs
    const gid = (ch: string) => (ch === ' ' ? 3 : ch.charCodeAt(0) - 29);
    const hexWord = (w: string) => `<${[...w].map((c) => gid(c).toString(16).padStart(4, '0')).join('')}>`;
    const payslipLines = [
      'Bulletin de paie', 'Periode novembre', 'Salarie Ahmed Benali', 'Matricule cnss', 'Salaire de base',
      'Cotisation cnss', 'Cotisation amo', 'Retenue cimr', 'Net a payer', 'Salaire brut imposable',
    ];
    const caseAContent = deflateSync(
      Buffer.from(
        'BT /F1 11 Tf 50 780 Td\n' + payslipLines.map((l) => `[${l.split(' ').map(hexWord).join(' -278 ')}] TJ 0 -16 Td`).join('\n') + '\nET',
        'latin1',
      ),
    );
    const caseAObjStm = deflateSync(
      Buffer.from(
        '5 0 6 120 << /Type /Font /Subtype /Type0 /BaseFont /ABCDEF+Arial /Encoding /Identity-H /DescendantFonts [6 0 R] >> ' +
          '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /ABCDEF+Arial >>',
        'latin1',
      ),
    );
    const caseAPdf = Buffer.concat([
      Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n', 'latin1'),
      Buffer.from(`4 0 obj << /Filter /FlateDecode /Length ${caseAContent.length} >>\nstream\n`, 'latin1'),
      caseAContent,
      Buffer.from(`\nendstream\nendobj\n7 0 obj << /Type /ObjStm /N 2 /First 10 /Filter /FlateDecode /Length ${caseAObjStm.length} >>\nstream\n`, 'latin1'),
      caseAObjStm,
      Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
    ]);
    const upCaseA = await real.inject({
      method: 'POST',
      url: `/v1/public/inbox-upload/${uploadToken}`,
      headers: {
        'content-type': 'application/octet-stream',
        'x-inbox-type': 'autre',
        'x-inbox-filename': encodeURIComponent('fable_case_a.pdf'),
      },
      payload: caseAPdf,
    });
    expect(upCaseA.statusCode).toBe(201);

    // Repro 4 (Fable Case B): Symbolic TrueType subset with shifted glyph-ID literal strings (no /ObjStm, no /Type0)
    const escLit = (s: string) => s.replace(/([()\\])/g, '\\$1');
    const litWord = (w: string) => `(${escLit([...w].map((c) => String.fromCharCode(gid(c))).join(''))})`;
    const caseBContent = deflateSync(
      Buffer.from(
        'BT /F1 11 Tf 50 780 Td\n' + payslipLines.map((l) => `[${l.split(' ').map(litWord).join(' -278 ')}] TJ 0 -16 Td`).join('\n') + '\nET',
        'latin1',
      ),
    );
    const caseBPdf = Buffer.concat([
      Buffer.from(
        '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n' +
          '5 0 obj << /Type /Font /Subtype /TrueType /BaseFont /ABCDEF+Arial /FirstChar 3 /LastChar 93 /FontDescriptor 6 0 R >> endobj\n' +
          '6 0 obj << /Type /FontDescriptor /FontName /ABCDEF+Arial /Flags 4 >> endobj\n' +
          `4 0 obj << /Filter /FlateDecode /Length ${caseBContent.length} >>\nstream\n`,
        'latin1',
      ),
      caseBContent,
      Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
    ]);
    const upCaseB = await real.inject({
      method: 'POST',
      url: `/v1/public/inbox-upload/${uploadToken}`,
      headers: {
        'content-type': 'application/octet-stream',
        'x-inbox-type': 'autre',
        'x-inbox-filename': encodeURIComponent('fable_case_b.pdf'),
      },
      payload: caseBPdf,
    });
    expect(upCaseB.statusCode).toBe(201);

    const unknowns = await sql<{ id: string; hr_gate: string; hr_gate_reason: string | null; status: string; check_reason: string | null }>(
      `SELECT id::text, hr_gate, hr_gate_reason, status, check_reason
         FROM inbox_items
        WHERE company_id = $1 AND id <> $2
        ORDER BY received_at DESC LIMIT 4`,
      [C.co.companyId, payslipItemId],
    );
    expect(unknowns).toHaveLength(4);
    for (const u of unknowns) {
      expect(u.hr_gate).toBe('unknown');
      expect(u.status).toBe('needs_check');
      expect(u.check_reason).toBe('hr_gate_unknown');
      // Hidden from AI channel even for Owner
      const aiGet = await exec('inbox.get', tok('owner'), { id: u.id }, true);
      expect(aiGet).toEqual({ ok: false, code: 'not_found' });
    }
    expect(unknowns.map((u) => u.hr_gate_reason).sort()).toEqual([
      'pdf_cid_font',
      'pdf_cid_font',
      // Fable round 4: Case B (subset TrueType, no standard encoding) is refused by the font dictionary rule.
      'pdf_custom_font',
      'pdf_image_only',
    ]);

    // Fake reader still records ZERO calls!
    let readerCalls = 0;
    const zeroReader: DocReader = {
      async read() {
        readerCalls++;
        return { model: 'fake', inputTokens: 0, outputTokens: 0, costMicroUsd: 0, reading: { class: 'other', fields: {}, confidence: {}, lines: [] } };
      },
    };
    // Fable S1 (2026-12-04): an ordinary kerned payslip (TJ arrays split inside words, as pdfTeX / Word
    // write them; 20 % and 50 % of letter gaps, fixed seeds) is hr and filed under RH, never clear.
    const escK = (s: string) => s.replace(/([()\\])/g, '\\$1');
    const kernedPayslip = (p: number, seed0: number) => {
      let seed = seed0;
      const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
      const lines = ['Bulletin de paie', 'Periode : novembre 2026', 'Nom et prenom : Salarie Fictif', 'Salaire de base 6 500,00', 'Cotisation CNSS 4,48 % 291,20', 'Total des retenues 1 228,10', 'Net a payer 5 921,90'];
      const content = 'BT /F1 11 Tf 50 780 Td\n' + lines.map((l) => {
        const parts: string[] = [];
        let cur = '';
        for (let i = 0; i < l.length; i++) {
          cur += l[i];
          if (i < l.length - 1 && l[i] !== ' ' && l[i + 1] !== ' ' && rnd() < p) {
            parts.push(cur);
            cur = '';
          }
        }
        parts.push(cur);
        return '[' + parts.map((x) => `(${escK(x)})`).join(` ${-(5 + Math.floor(rnd() * 60))} `) + '] TJ 0 -16 Td';
      }).join('\n') + '\nET';
      const body = deflateSync(Buffer.from(content, 'latin1'));
      return Buffer.concat([
        Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >> endobj\n4 0 obj << /Filter /FlateDecode /Length ${body.length} >>\nstream\n`, 'latin1'),
        body,
        Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
      ]);
    };
    for (const [p, seed] of [[0.2, 7919], [0.5, 15838]] as const) {
      const upK = await real.inject({
        method: 'POST',
        url: `/v1/public/inbox-upload/${uploadToken}`,
        headers: { 'content-type': 'application/octet-stream', 'x-inbox-type': 'autre', 'x-inbox-filename': encodeURIComponent('releve.pdf') },
        payload: kernedPayslip(p, seed),
      });
      expect(upK.statusCode).toBe(201);
      const k = await sql<{ hr_gate: string; status: string; hr_drive_document_id: string | null }>(
        `SELECT hr_gate, status, hr_drive_document_id::text FROM inbox_items WHERE company_id = $1 ORDER BY received_at DESC, id LIMIT 1`,
        [C.co.companyId],
      );
      expect([p, k[0]!.hr_gate, k[0]!.status]).toEqual([p, 'hr', 'not_read']);
      expect(k[0]!.hr_drive_document_id).toMatch(/^[0-9a-f-]{36}$/);
    }

    const gated2b = await runInboxGateOnce({ pool, files: diskStore(dir), masterKey: master, batch: 100 });
    expect(Object.values(gated2b).filter((g) => g === 'clear')).toEqual([]);
    const out = await aiChannel(runInboxOnce)({ pool, files: diskStore(dir), masterKey: master, reader: zeroReader, batch: 20 });
    expect(out).toEqual({});
    expect(readerCalls).toBe(0);
  });

  it('step 3: supplier invoice with CNSS footer via same link -> clear -> accepted -> bills.propose -> bills.confirm -> balanced ledger', async () => {
    const invoicePdf = makeAsciiPdf(
      'FACTURE N FA202699 - FOURNISSEUR 1 SARL - ICE 000000000000003 - CNSS 4455667 - Total TTC 12000.00 DH - TVA 2000.00 DH',
    );
    const up = await real.inject({
      method: 'POST',
      url: `/v1/public/inbox-upload/${uploadToken}`,
      headers: {
        'content-type': 'application/octet-stream',
        'x-inbox-type': 'facture',
        'x-inbox-filename': encodeURIComponent('facture_fournisseur_99.pdf'),
        'x-inbox-sender-name': encodeURIComponent('Fournisseur 1 Comptabilite'),
      },
      payload: invoicePdf,
    });
    expect(up.statusCode).toBe(201);

    const rows = await sql<{ id: string; hr_gate: string; external: boolean; accepted_at: string | null; file_id: string }>(
      `SELECT i.id::text, i.hr_gate, i.external, i.accepted_at::text, x.file_id::text
         FROM inbox_items i
         JOIN inbox_item_files x ON x.company_id = i.company_id AND x.item_id = i.id AND x.page_no = 1
        WHERE i.company_id = $1 AND i.id <> $2
        ORDER BY i.received_at DESC LIMIT 1`,
      [C.co.companyId, payslipItemId],
    );
    expect(rows).toHaveLength(1);
    invoiceItemId = rows[0]!.id;
    invoiceFileId = rows[0]!.file_id;
    expect(rows[0]!.hr_gate).toBe('clear');
    expect(rows[0]!.external).toBe(true);
    expect(rows[0]!.accepted_at).toBeNull();

    // Before acceptance: bills.propose refuses the unaccepted external inbox file
    const beforeAccept = await op('bills.propose', tok('achats'), {
      clientEventId: randomUUID(),
      fileId: invoiceFileId,
      kind: 'invoice',
      header: {
        supplierId: C.p.supplier,
        supplierRef: 'C10-FA-99',
        invoiceDate: '2026-11-22',
        dueDate: '2026-12-22',
        totalCentimes: 1_200_000,
        vatCentimes: 200_000,
        correctsId: null,
      },
      lines: [{ description: 'Fourniture ciment chaîne 10', lineTotalCentimes: 1_200_000, vatCentimes: 200_000, vatRateBp: 2000 }],
    });
    expect(beforeAccept.status).toBe(404);

    // Office accepts the external item via inbox.accept_external
    expect((await op('inbox.accept_external', tok('achats'), { id: invoiceItemId, accept: true })).status).toBe(200);

    // Now bills.propose attaches the accepted clear inbox file and creates a draft bill
    const bill = await data<{ id: string }>('bills.propose', tok('achats'), {
      clientEventId: randomUUID(),
      fileId: invoiceFileId,
      kind: 'invoice',
      header: {
        supplierId: C.p.supplier,
        supplierRef: 'C10-FA-99',
        invoiceDate: '2026-11-22',
        dueDate: '2026-12-22',
        totalCentimes: 1_200_000,
        vatCentimes: 200_000,
        correctsId: null,
      },
      lines: [{ description: 'Fourniture ciment chaîne 10', lineTotalCentimes: 1_200_000, vatCentimes: 200_000, vatRateBp: 2000 }],
    });
    expect(bill.id).toMatch(/^[0-9a-f-]{36}$/);

    // Existing procure-to-pay continues: confirm the bill -> balanced CGNC ledger
    await data('bills.confirm', tok('achats'), { clientEventId: randomUUID(), billId: bill.id });
    const confirmed = await sql<{ status: string; photo_path: string; total_centimes: string }>(
      `SELECT status::text, photo_path, total_centimes::text FROM supplier_invoices WHERE id = $1`,
      [bill.id],
    );
    expect(confirmed[0]).toEqual({
      status: 'confirmed',
      photo_path: `file:${invoiceFileId}`,
      total_centimes: '1200000',
    });
    await ledgerBalanced(C.co.companyId);
  });
});
