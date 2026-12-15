// MP1b through the API (0103): the bordereau des prix PDF (POST /v1/documents/tender/:id/pdf: per bid
// lot the HT lines, Total HT / TVA per rate / Total TTC, the TTC in words; the tender total; DH;
// "Document de travail — non déposé" before filing; tenders.view; company wall; plan gate), the list
// rows (activityState, submittedLateEntry, siteVisitLocal), tenders.get submittedAtLocal / checkRedo,
// guarantees.get checkRedo, Drive links to a tender / a guarantee (drive_documents.link). Test values only.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, seedPartners, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { sentence } from '../src/pdf/bordereau.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let pool: DbPool;
let dir: string;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: SeededCompany, role: Role) => {
  const k = `${c.companyId}.${role}`;
  contexts.set(k, { userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId, isShop: false });
  return k;
};
type Body = { data?: unknown; code?: string };
async function op(name: string, token: string, payload: object = {}): Promise<{ status: number; body: Body }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as Body };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
const pdf = (token: string, id: string) => app.inject({ method: 'POST', url: `/v1/documents/tender/${id}/pdf`, headers: bearer(token) });
const download = (token: string, id: string) => app.inject({ method: 'GET', url: `/v1/files/${id}`, headers: bearer(token) });
const admin = <R>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<R & Record<string, unknown>>(sql, params));
const setEnd = (c: SeededCompany, offsetDays: number) =>
  admin(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) + $2::int WHERE id = $1`, [c.companyId, offsetDays]);

const WIN = new Map([[0x97, '—'], [0x96, '–'], [0x92, '’'], [0x80, '€']]);
/** Text drawn by the PDF (as api/test/pdf.test.ts): every TJ array = one piece, WinAnsi decoded. */
function pdfText(buf: Buffer): string {
  const s = buf.toString('latin1');
  const pieces: string[] = [];
  for (const m of s.matchAll(/\[((?:<[0-9a-fA-F]*>\s*-?[\d.]*\s*)+)\]\s*TJ/g)) {
    let piece = '';
    for (const h of m[1]!.matchAll(/<([0-9a-fA-F]*)>/g)) for (const b of Buffer.from(h[1]!, 'hex')) piece += WIN.get(b) ?? String.fromCharCode(b);
    pieces.push(piece);
  }
  return pieces.join('\n');
}
/** The same text on one line (a sentence wrapped over several lines reads whole). */
const flat = (s: string) => s.replace(/\s+/g, ' ');
async function pdfOf(token: string, id: string): Promise<{ fileId: string; text: string; pages: number }> {
  const r = await pdf(token, id);
  if (r.statusCode !== 200) throw new Error(`pdf ${r.statusCode} ${r.body}`);
  const { fileId } = r.json() as { fileId: string };
  const f = await download(token, fileId);
  expect(f.headers['content-type']).toBe('application/pdf');
  const pages = (f.rawPayload.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
  return { fileId, text: pdfText(f.rawPayload), pages };
}

type Row = Record<string, unknown>;
let T = '';
let LOT1 = '';
let LOT2 = '';

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'BTP A');
  B = await seedCompany(t, 'BTP B');
  await seedPartners(t, A);
  await seedPartners(t, B);
  await admin(`INSERT INTO vat_rates (company_id, rate_bp, label) VALUES ($1, 1000, 'test 10') ON CONFLICT DO NOTHING`, [A.companyId]);
  pool = poolFor(t, 4);
  dir = mkdtempSync(join(tmpdir(), 'erp-mp1b-'));
  app = buildServer({ db: pool, config: testConfig({ filesDir: dir }), sessions: mirrorSessions(sessions) });
  await app.ready();

  const v = tok(A, 'ventes');
  T = (
    await data<{ id: string }>('tenders.create', v, {
      clientEventId: randomUUID(),
      reference: 'AO 7/2030',
      buyerName: 'Commune Test',
      object: 'Fourniture et pose de mobilier scolaire',
      nature: 'fournitures',
      cautionCentimes: 50_000,
      submissionDeadline: '2030-12-09T10:00',
      siteVisitAt: '2030-11-25T09:30',
      offerValidityDays: 90,
    })
  ).id;
  LOT1 = (await data<{ id: string }>('tender_lots.save', v, { tenderId: T, lotNo: 1, object: 'Tables' })).id;
  LOT2 = (await data<{ id: string }>('tender_lots.save', v, { tenderId: T, lotNo: 2, object: 'Deux taux' })).id;
  const lot3 = (await data<{ id: string }>('tender_lots.save', v, { tenderId: T, lotNo: 3, object: 'Non soumissionné', weBid: false })).id;
  await data('tender_lines.save', v, { tenderId: T, fields: { kind: 'section', designation: 'Mobilier', lotId: LOT1 } });
  // F1 case: 7 lines of 1 x 10.12 DH at 20 % -> HT 70.84, VAT 14.17 (14.14 per line), TTC 85.01.
  await data('tender_lines.import', v, {
    tenderId: T,
    lotId: LOT1,
    lines: Array.from({ length: 7 }, (_, i) => ({ priceNo: String(i + 1), designation: `Table type ${i + 1}`, unit: 'u', quantity: 1, unitPriceCentimes: 1012, vatRateBp: 2000 })),
  });
  // Two rates: 10.00 at 20 % and 10.05 at 10 % -> VAT 2.00 + 1.01 = 3.01, TTC 23.06.
  await data('tender_lines.import', v, {
    tenderId: T,
    lotId: LOT2,
    lines: [
      { priceNo: '8', designation: 'Chaise', unit: 'u', quantity: 1, unitPriceCentimes: 1000, vatRateBp: 2000 },
      { priceNo: '9', designation: 'Manuel', unit: 'u', quantity: 1, unitPriceCentimes: 1005, vatRateBp: 1000 },
    ],
  });
  await data('tender_lines.import', v, { tenderId: T, lotId: lot3, lines: [{ designation: 'Ligne du lot non soumis', quantity: 3, unitPriceCentimes: 99999, vatRateBp: 2000 }] });
  await data('tender_lines.save', tok(A, 'owner'), {
    tenderId: T,
    lineId: (await data<{ lines: Row[] }>('tender_lines.list', v, { tenderId: T })).lines[1]!.id,
    fields: { estimatedCostCentimes: 777_777 },
  });
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('the bordereau PDF', () => {
  it('per bid lot: HT lines, Total HT / TVA per rate / Total TTC and the TTC in words; the tender total = tenders.get; DH; working-copy mark; never a cost', async () => {
    const { text, fileId } = await pdfOf(tok(A, 'ventes'), T);
    const f = flat(text);
    for (const s of [
      'Bordereau des prix — Détail estimatif',
      "Appel d'offres n° AO 7/2030",
      "Maître d'ouvrage : Commune Test",
      'Date limite de dépôt : 09/12/2030 à 10:00',
      "Validité de l'offre : 90 jours",
      'Document de travail — non déposé',
      'Lot n° 1 : Tables',
      'Lot n° 2 : Deux taux',
      'Mobilier',
      'Table type 7',
      '10,12',
      '70,84 DH',
      '14,17 DH',
      '85,01 DH',
      'TVA 20 %',
      'TVA 10 % (sur 10,05)',
      '23,06 DH',
      "Total TTC de l'offre",
      '108,07 DH',
      sentence('quatre-vingt-cinq dirhams et un centime', 1),
      sentence('vingt-trois dirhams et six centimes', 2),
      sentence('cent huit dirhams et sept centimes', null, true),
    ]) {
      expect(f, s).toContain(s);
    }
    // Lot 3 is not bid: not printed. No cost, no MAD, no number.
    expect(f).not.toContain('Ligne du lot non soumis');
    expect(f).not.toContain('7 777,77');
    expect(f).not.toContain('MAD');
    // 14,14 would be the sum of the line VATs: never printed.
    expect(f).not.toContain('14,14');
    const g = await data<Row>('tenders.get', tok(A, 'ventes'), { tenderId: T });
    expect([g.bidHtCentimes, g.bidVatCentimes, g.bidTtcCentimes]).toEqual([7084 + 2005, 1417 + 301, 10807]);
    // Same content asked again -> the same file.
    expect((await pdfOf(tok(A, 'ventes'), T)).fileId).toBe(fileId);
  });

  it('a long bordereau runs over several pages, each with its foot line and mark; the figures still come from the server', async () => {
    const v = tok(A, 'ventes');
    const T2 = (await data<{ id: string }>('tenders.create', v, { clientEventId: randomUUID(), reference: 'AO LONG', buyerName: 'Office Test', object: 'Voirie', nature: 'travaux' })).id;
    await data('tender_lines.import', v, {
      tenderId: T2,
      lotId: null,
      lines: Array.from({ length: 120 }, (_, i) => ({
        priceNo: String(i + 1),
        designation: `Prix ${i + 1} : ${'fourniture, transport et mise en œuvre '.repeat(i % 4 === 0 ? 4 : 1)}`.trim(),
        unit: 'm2',
        quantity: 2.5,
        unitPriceCentimes: 1000,
        vatRateBp: 2000,
      })),
    });
    const { text, pages } = await pdfOf(v, T2);
    expect(pages).toBeGreaterThan(2);
    const f = flat(text);
    expect(f).toContain(`AO LONG — page 1 / ${pages}`);
    expect(f).toContain(`AO LONG — page ${pages} / ${pages}`);
    expect(f.split('Document de travail — non déposé').length - 1).toBe(pages);
    // 120 x 25.00 = 3 000.00 HT, VAT 600.00, TTC 3 600.00; one group: no "offre" total block.
    expect(f).toContain('3 000,00 DH');
    expect(f).toContain('3 600,00 DH');
    expect(f).toContain(sentence('trois mille six cents dirhams', null));
    expect(f).not.toContain("Total TTC de l'offre");
    expect(f).toContain('Prix 120');
  });

  it('rights and wall: the Checker prints (tenders.view); achats 403; B and an unknown id 404', async () => {
    expect((await pdf(tok(A, 'checker'), T)).statusCode).toBe(200);
    const a = await pdf(tok(A, 'achats'), T);
    expect([a.statusCode, (a.json() as Body).code]).toEqual([403, 'forbidden_role']);
    const b = await pdf(tok(B, 'owner'), T);
    expect([b.statusCode, (b.json() as Body).code]).toEqual([404, 'not_found']);
    expect((await pdf(tok(A, 'owner'), randomUUID())).statusCode).toBe(404);
  });

  it('plan gate: read-only still prints; blocked -> account_blocked', async () => {
    try {
      await setEnd(A, -1);
      expect((await pdf(tok(A, 'ventes'), T)).statusCode).toBe(200);
      await setEnd(A, -31);
      const r = await pdf(tok(A, 'ventes'), T);
      expect([r.statusCode, (r.json() as Body).code]).toEqual([403, 'account_blocked']);
    } finally {
      await setEnd(A, 30);
    }
  });
});

describe('list rows, get, guarantees.get, Drive links', () => {
  it('tenders.list rows: activityState (one call per page), submittedLateEntry, siteVisitLocal', async () => {
    const v = tok(A, 'ventes');
    const type = (await admin<{ id: string }>(`SELECT id::text FROM activity_types WHERE company_id = $1 ORDER BY sort, key LIMIT 1`, [A.companyId]))[0]!.id;
    await data('activities.plan', v, {
      recordType: 'tender',
      recordId: T,
      activityTypeId: type,
      summary: 'Visite du site',
      dueDate: '2030-11-25',
      assignedUserId: A.userIds.ventes,
      clientEventId: randomUUID(),
    });
    const page = await data<{ rows: Row[] }>('tenders.list', v, { search: { field: 'reference', text: 'AO 7/2030' } });
    expect(page.rows[0]).toMatchObject({ id: T, activityState: 'planned', submittedLateEntry: false, siteVisitLocal: '2030-11-25T09:30' });
    const all = await data<{ rows: Row[] }>('tenders.list', v, {});
    expect(all.rows.find((r) => r.reference === 'AO LONG')).toMatchObject({ activityState: 'none', siteVisitLocal: null });
  });

  it('tenders.get: submittedAtLocal (Casablanca text) once filed; checkRedo after an edit that followed an approval; guarantees.get checkRedo', async () => {
    const v = tok(A, 'ventes');
    const T3 = (
      await data<{ id: string }>('tenders.create', v, { clientEventId: randomUUID(), reference: 'AO REDO', buyerName: 'B', object: 'O', nature: 'travaux', submissionDeadline: '2030-06-01T10:00' })
    ).id;
    const L = (await data<{ id: string }>('tender_lines.save', v, { tenderId: T3, fields: { designation: 'F', quantity: 1, unitPriceCentimes: 100, vatRateBp: 2000 } })).id;
    expect(await data<Row>('tenders.get', v, { tenderId: T3 })).toMatchObject({ checkState: 'none', checkRedo: false, submittedAtLocal: null });
    const { checkId } = await data<{ checkId: string }>('tenders.request_check', v, { tenderId: T3 });
    await data('checks.decide', tok(A, 'checker'), { checkId, approve: true, note: null });
    expect(await data<Row>('tenders.get', v, { tenderId: T3 })).toMatchObject({ checkState: 'approved', checkRedo: false });
    await data('tender_lines.save', v, { tenderId: T3, lineId: L, fields: { unitPriceCentimes: 110 } });
    expect(await data<Row>('tenders.get', v, { tenderId: T3 })).toMatchObject({ checkState: 'none', checkRedo: true });
    // Filed (set in the database, as tenders-flow does for the lost path): the Casablanca text comes back.
    await admin(`UPDATE tenders SET stage = 'depose', submitted_at = '2030-05-30 09:15+00', submitted_by = $2, submitted_rev = bid_rev WHERE id = $1`, [T3, A.userIds.admin]);
    const filed = await data<Row>('tenders.get', v, { tenderId: T3 });
    // 09:15 with tz data 2026c or later (Morocco on UTC+0), 10:15 / 11:15 with older data (Verdict MP1 ruling 5).
    expect(filed.submittedAtLocal).toMatch(/^2030-05-30T(09|10|11):15$/);
    // The filed bordereau: no working-copy mark, the filing time printed.
    const p = flat((await pdfOf(v, T3)).text);
    expect(p).not.toContain('Document de travail — non déposé');
    expect(p).toContain(`Offre déposée le : 30/05/2030 à ${(filed.submittedAtLocal as string).slice(11)}`);
    // A guarantee approved then edited.
    const G = (await data<{ rows: Row[] }>('guarantees.list', v, { tenderId: T })).rows[0]!.id as string;
    await data('guarantees.save', v, { clientEventId: randomUUID(), guaranteeId: G, fields: { status: 'active', bank: 'Banque Test', reference: 'CP-9', issuedOn: '2026-11-15' } });
    const gc = (await data<{ checkId: string }>('guarantees.request_check', v, { guaranteeId: G })).checkId;
    await data('checks.decide', tok(A, 'checker'), { checkId: gc, approve: true, note: null });
    expect(await data<Row>('guarantees.get', v, { guaranteeId: G })).toMatchObject({ checkState: 'approved', checkRedo: false });
    await data('guarantees.save', v, { clientEventId: randomUUID(), guaranteeId: G, fields: { reference: 'CP-10' } });
    expect(await data<Row>('guarantees.get', v, { guaranteeId: G })).toMatchObject({ checkState: 'none', checkRedo: true });
  });

  it('Drive: a document in the tender folder is linked to the tender (and one to its guarantee); the tender counts it; achats refused; B not_found', async () => {
    const v = tok(A, 'ventes');
    const folder = (await data<Row>('tenders.get', v, { tenderId: T })).driveFolderId as string;
    const mk = async (co: SeededCompany, folderId: string | null) =>
      (
        await admin<{ id: string }>(
          `INSERT INTO drive_documents (company_id, folder_id, name, owner_id)
           SELECT $1, f.id, $2, $3 FROM drive_folders f WHERE f.company_id = $1 AND (f.id = $4::uuid OR ($4::uuid IS NULL AND f.system_key = 'societe'))
           RETURNING id::text AS id`,
          [co.companyId, `Récépissé ${randomUUID().slice(0, 6)}`, co.userIds.owner, folderId],
        )
      )[0]!.id;
    const receipt = await mk(A, folder);
    await data('drive_documents.link', v, { id: receipt, recordType: 'tender', recordId: T });
    // (drive.record_documents lists documents with a stored version only; these rows have none: counted here.)
    expect((await data<Row>('tenders.get', v, { tenderId: T })).documentCount).toBe(1);
    const G = (await data<{ rows: Row[] }>('guarantees.list', v, { tenderId: T })).rows[0]!.id as string;
    const gdoc = await mk(A, folder);
    await data('drive_documents.link', v, { id: gdoc, recordType: 'guarantee', recordId: G });
    expect(await admin<{ ty: string; id: string }>('SELECT linked_type::text AS ty, linked_id::text AS id FROM drive_documents WHERE id = $1', [gdoc])).toEqual([{ ty: 'guarantee', id: G }]);
    const other = await mk(A, null);
    expect((await op('drive_documents.link', tok(A, 'achats'), { id: other, recordType: 'tender', recordId: T })).status).toBeGreaterThanOrEqual(403);
    const bDoc = await mk(B, null);
    expect(await op('drive_documents.link', tok(B, 'owner'), { id: bDoc, recordType: 'tender', recordId: T })).toEqual({ status: 404, body: { code: 'not_found' } });
  });
});

describe('checks.decide expectedRev (stale)', () => {
  it('stale -> 409 and the check still waits; matching -> approved; absent -> as before; qualifications carry rev', async () => {
    const v = tok(A, 'ventes');
    const T4 = (
      await data<{ id: string }>('tenders.create', v, { clientEventId: randomUUID(), reference: 'AO STALE', buyerName: 'B', object: 'O', nature: 'travaux', submissionDeadline: '2030-06-01T10:00' })
    ).id;
    await data('tender_lines.save', v, { tenderId: T4, fields: { designation: 'F', quantity: 1, unitPriceCentimes: 100, vatRateBp: 2000 } });
    const { checkId } = await data<{ checkId: string }>('tenders.request_check', v, { tenderId: T4 });
    const seen = (await data<Row>('checks.get', tok(A, 'checker'), { checkId })).subjectRev as number;
    expect(await op('checks.decide', tok(A, 'checker'), { checkId, approve: true, note: null, expectedRev: seen + 1 })).toEqual({ status: 409, body: { code: 'stale' } });
    expect((await data<Row>('checks.get', tok(A, 'checker'), { checkId })).status).toBe('waiting');
    await data('checks.decide', tok(A, 'checker'), { checkId, approve: true, note: null, expectedRev: seen });
    expect((await data<Row>('tenders.get', v, { tenderId: T4 })).checkState).toBe('approved');
    const q = (await data<{ id: string }>('company_qualifications.save', v, { fields: { sectorCode: 'Q', class: '3' } })).id;
    const row = (await data<Row[]>('company_qualifications.list', tok(A, 'checker'))).find((x) => x.id === q)!;
    expect(row.rev).toEqual(expect.any(Number));
    const qc = (await data<{ checkId: string }>('company_qualifications.request_check', v, { qualificationId: q })).checkId;
    // Absent expectedRev: the old call shape still decides.
    await data('checks.decide', tok(A, 'checker'), { checkId: qc, approve: true, note: null });
    expect((await data<Row[]>('company_qualifications.list', v)).find((x) => x.id === q)).toMatchObject({ checkState: 'approved' });
  });

  it('R2-T15-001: approving stale tender_bid, guarantee, or company_qualification with expectedRev omitted -> 409 stale; rejecting still works', async () => {
    const v = tok(A, 'ventes');
    const c = tok(A, 'checker');

    // 1. tender_bid
    const T5 = (
      await data<{ id: string }>('tenders.create', v, {
        clientEventId: randomUUID(),
        reference: 'AO STALE NORV',
        buyerName: 'B',
        object: 'O',
        nature: 'travaux',
        submissionDeadline: '2030-06-01T10:00',
        cautionCentimes: 25000,
      })
    ).id;
    await data('tender_lines.save', v, { tenderId: T5, fields: { designation: 'F', quantity: 1, unitPriceCentimes: 100, vatRateBp: 2000 } });
    const { checkId: tc } = await data<{ checkId: string }>('tenders.request_check', v, { tenderId: T5 });
    await admin(`UPDATE tenders SET bid_rev = bid_rev + 1 WHERE id = $1`, [T5]);
    expect(await op('checks.decide', c, { checkId: tc, approve: true, note: null })).toEqual({ status: 409, body: { code: 'stale' } });
    expect((await data<Row>('checks.get', c, { checkId: tc })).status).toBe('waiting');
    await data('checks.decide', c, { checkId: tc, approve: false, note: 'Obsolète' });
    expect((await data<Row>('checks.get', c, { checkId: tc })).status).toBe('rejected');

    // 2. guarantee
    const G5 = (await data<{ rows: Row[] }>('guarantees.list', v, { tenderId: T5 })).rows[0]!.id as string;
    await data('guarantees.save', v, { clientEventId: randomUUID(), guaranteeId: G5, fields: { status: 'active', bank: 'BT', reference: 'R-STALE', issuedOn: '2026-11-02' } });
    const { checkId: gc } = await data<{ checkId: string }>('guarantees.request_check', v, { guaranteeId: G5 });
    await admin(`UPDATE guarantees SET rev = rev + 1 WHERE id = $1`, [G5]);
    expect(await op('checks.decide', c, { checkId: gc, approve: true, note: null })).toEqual({ status: 409, body: { code: 'stale' } });
    expect((await data<Row>('checks.get', c, { checkId: gc })).status).toBe('waiting');
    await data('checks.decide', c, { checkId: gc, approve: false, note: 'Obsolète' });
    expect((await data<Row>('checks.get', c, { checkId: gc })).status).toBe('rejected');

    // 3. company_qualification
    const q5 = (await data<{ id: string }>('company_qualifications.save', v, { fields: { sectorCode: 'Q2', class: '4' } })).id;
    const { checkId: qc } = await data<{ checkId: string }>('company_qualifications.request_check', v, { qualificationId: q5 });
    await admin(`UPDATE company_qualifications SET rev = rev + 1 WHERE id = $1`, [q5]);
    expect(await op('checks.decide', c, { checkId: qc, approve: true, note: null })).toEqual({ status: 409, body: { code: 'stale' } });
    expect((await data<Row>('checks.get', c, { checkId: qc })).status).toBe('waiting');
    await data('checks.decide', c, { checkId: qc, approve: false, note: 'Obsolète' });
    expect((await data<Row>('checks.get', c, { checkId: qc })).status).toBe('rejected');
  });
});

