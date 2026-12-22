// Customers import, 2026-12-22 (found by the screen tests), through the API with the real IMPORT_TARGETS. Invented
// companies and values only; files built in the test.
//   - the « E-mail » column goes to the customer's E-mails tab (customers.set_mail), checked first; importing switches
//     nothing on, records no refusal, and never touches a customer already in Mosaid
//   - « Télécharger les lignes refusées »: our own file keeps its protective apostrophes and, sent back, reads as typed
import { randomUUID } from 'node:crypto';
import { importMessage } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REASON_HEADER } from '../src/imports/routes.js';
import { csvFile, setPermission, startHarness, type Harness } from './fixtures/imports-harness.js';
import { xlsxFile } from './fixtures-imports.js';
import { bearer } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness(['Import E-mail A', 'Import E-mail B']);
  // a seller who may import: no owner right is needed, none is given
  await setPermission(h, h.A, 'ventes', 'data.import', true);
});
afterAll(async () => {
  await h.close();
});

describe('customers: the « E-mail » column', () => {
  const HEADER = ['Nom', 'Téléphone', 'Adresse e-mail'];
  const MAPPING = { name: 0, phone: 1, email: 2 };
  const settings = async () => ({
    screen: (await h.op('mail.settings_get', h.tok(h.A, 'owner'))).body.data,
    mail: await h.count('SELECT count(*)::int AS n FROM mail_settings'),
    collection: await h.count('SELECT count(*)::int AS n FROM collection_settings'),
    outbox: await h.count('SELECT count(*)::int AS n FROM mail_outbox'),
  });
  const mailOf = async (name: string) =>
    h.t.asAdmin((q) =>
      q<{ email: string | null; preferred_language: string; opted_out: boolean }>(
        'SELECT email, preferred_language, email_optout_at IS NOT NULL AS opted_out FROM customers WHERE company_id = $1 AND name = $2',
        [h.A.companyId, name],
      ),
    );

  it('is recognised, checked, and kept in the E-mails tab; no automatic e-mail is switched on', async () => {
    const seller = h.tok(h.A, 'ventes');
    const before = await settings();
    expect(before.screen).toMatchObject({ masterOn: false, c1On: false, c2On: false, c3On: false });

    // a customer typed by hand, who refused the automatic e-mails
    const made = await h.op('customers.create', seller, { name: 'Email Existant' });
    const existing = (made.body.data as { id: string }).id;
    expect((await h.op('customers.set_mail', seller, { customerId: existing, email: 'lui@atlas.test', language: 'ar', optedOut: true })).status).toBe(200);

    const jobId = randomUUID();
    const file = csvFile(HEADER, [
      ['Email Un', '0612345678', ' Contact@Atlas-Un.TEST '],
      ['Email Deux', '0612345679', ''],
      ['Email Trois', '0612345680', 'contact@atlas'],
      ['Email Quatre', '0612345681', 'a@atlas.test / b@atlas.test'],
      ['Email Existant', '', 'autre@atlas.test'],
    ]);
    const up = await h.upload(seller, jobId, file, 'customers');
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    expect(up.body.suggested).toEqual(MAPPING);
    expect(up.body.unused).toEqual([]);

    const hash = await h.mapJob(seller, jobId, MAPPING);
    await h.checkAll(seller, jobId);
    // the test writes nothing
    expect(await mailOf('Email Un')).toEqual([]);
    const { rows } = await h.rowsOf(seller, jobId);
    expect(rows.map((r) => [r.line, r.status, r.code])).toEqual([
      [2, 'ok', null],
      [3, 'ok', null],
      [4, 'error', 'invalid_value'],
      [5, 'error', 'invalid_value'],
      [6, 'warning', 'exists'],
    ]);
    const said = (i: number, language = 'fr') => importMessage(rows[i]!.code!, rows[i]!.params as Record<string, string>, language);
    expect(said(2)).toBe('E-mail : valeur illisible (contact@atlas) — adresse e-mail incorrecte (exemple : contact@example.com)');
    expect(said(3)).toBe('E-mail : valeur illisible (a@atlas.test / b@atlas.test) — une seule adresse e-mail par client');
    expect(said(2, 'ar')).toContain('البريد الإلكتروني');

    expect((await h.runAll(seller, jobId, hash)).counts).toEqual({ created: 2, error: 2, exists: 1 });
    expect(await mailOf('Email Un')).toEqual([{ email: 'contact@atlas-un.test', preferred_language: 'fr', opted_out: false }]);
    expect(await mailOf('Email Deux')).toEqual([{ email: null, preferred_language: 'fr', opted_out: false }]);
    expect(await mailOf('Email Trois')).toEqual([]);
    // the customer already there keeps his address, his language and his refusal
    expect(await mailOf('Email Existant')).toEqual([{ email: 'lui@atlas.test', preferred_language: 'ar', opted_out: true }]);

    // the E-mails tab shows it, and everything automatic is as the owner left it
    const [un] = await h.t.asAdmin((q) => q<{ id: string }>(`SELECT id FROM customers WHERE company_id = $1 AND name = 'Email Un'`, [h.A.companyId]));
    expect((await h.op('customers.get_mail', seller, { customerId: un!.id })).body.data).toEqual({ email: 'contact@atlas-un.test', language: 'fr', optedOut: false });
    expect(await settings()).toEqual(before);
  });

  it('suppliers: no field takes it, the column is left out as before', async () => {
    const owner = h.tok(h.A, 'owner');
    const jobId = randomUUID();
    const up = await h.upload(owner, jobId, csvFile(['Nom', 'E-mail'], [['Email Fournisseur', 'contact@atlas.test']]), 'suppliers');
    expect(up.body.suggested).toEqual({ name: 0 });
    expect(up.body.unused).toEqual(['E-mail']);
    // forced all the same: the test refuses the mapping
    await h.mapJob(owner, jobId, { name: 0, email: 1 });
    expect((await h.post(`/v1/imports/${jobId}/check`, owner, { fromRow: 0 })).body.code).toBe('invalid_input');
  });
});

describe('« Télécharger les lignes refusées », then the same file sent back', () => {
  const HEADER = ['Nom', 'Téléphone', 'Adresse', 'Délai de paiement (jours)'];
  const MAPPING = { name: 0, phone: 1, address: 2, paymentTermsDays: 3 };
  // every text starts with a sign a spreadsheet would run as a formula; the last cell is the one to correct
  const TYPED = ['+Plus Négoce', '+212 6 12 34 56 78', '@ Zone industrielle', '60 jours'];

  it('the file is still protected; sent back it is refused for its real mistake only; corrected, it imports as typed', async () => {
    const owner = h.tok(h.A, 'owner');
    const first = randomUUID();
    expect((await h.upload(owner, first, csvFile(HEADER, [TYPED]), 'customers')).body.suggested).toEqual(MAPPING);
    const hash = await h.mapJob(owner, first, MAPPING);
    await h.checkAll(owner, first);
    expect((await h.runAll(owner, first, hash)).counts).toEqual({ error: 1 });

    const report = await h.app.inject({ method: 'GET', url: `/v1/imports/${first}/report`, headers: bearer(owner) });
    expect(report.statusCode).toBe(200);
    // our zip is stored, not compressed: the cells as the spreadsheet will get them
    const texts = [...report.rawPayload.toString('utf8').matchAll(/<t xml:space="preserve">([^<]*)<\/t>/g)].map((m) => m[1]!);
    expect(texts).toEqual([...HEADER, REASON_HEADER, "'+Plus Négoce", "'+212 6 12 34 56 78", "'@ Zone industrielle", '60 jours', expect.stringMatching(/^ligne 2 : Délai de paiement \(jours\)/)]);

    const again = randomUUID();
    const back = await h.upload(owner, again, report.rawPayload, 'customers', 'lignes-refusees.xlsx');
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body.suggested).toEqual(MAPPING);
    expect(back.body.unused).toEqual([REASON_HEADER]);
    expect(back.body.sample[0]!.slice(0, 4)).toEqual(TYPED);
    await h.mapJob(owner, again, MAPPING);
    await h.checkAll(owner, again);
    expect((await h.rowsOf(owner, again)).rows[0]).toMatchObject({ status: 'error', code: 'invalid_value', params: { field: 'Délai de paiement (jours)', value: '60 jours' } });

    // corrected and saved by the spreadsheet, which keeps our apostrophes as part of the text
    const corrected = xlsxFile({ sheets: [{ name: 'Lignes refusées', rows: [texts.slice(0, 5), [...texts.slice(5, 8), 60, texts[9]!]] }] });
    const last = randomUUID();
    expect((await h.upload(owner, last, corrected, 'customers', 'lignes-refusees.xlsx')).status).toBe(200);
    const lastHash = await h.mapJob(owner, last, MAPPING);
    await h.checkAll(owner, last);
    expect((await h.runAll(owner, last, lastHash)).counts).toEqual({ created: 1 });
    const made = await h.t.asAdmin((q) =>
      q<{ name: string; phone: string; address: string; payment_terms_days: number }>(`SELECT name, phone, address, payment_terms_days FROM customers WHERE company_id = $1 AND name LIKE '%Plus Négoce'`, [h.A.companyId]),
    );
    expect(made).toEqual([{ name: '+Plus Négoce', phone: '0612345678', address: '@ Zone industrielle', payment_terms_days: 60 }]);
  });
});
