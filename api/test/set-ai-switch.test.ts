// CLI set-ai-switch (0097): adds a company sector and flips the AI switch of one document type,
// as the admin login. Argument errors are refused before the database.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { parseSetAiSwitchArgs, SET_AI_SWITCH_USAGE, setAiSwitch } from '../src/cli/set-ai-switch.js';

let t: TestDb;
let A: SeededCompany;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'CLI IA');
});
afterAll(async () => {
  await t.db.close();
});

describe('set-ai-switch', () => {
  it('sector added (idempotent); switch on with model and pack, then off keeps them', async () => {
    const id = A.companyId;
    expect(await setAiSwitch(t.db, parseSetAiSwitchArgs(['--company', id, '--sector', 'btp']))).toBeNull();
    await setAiSwitch(t.db, parseSetAiSwitchArgs(['--company', id, '--sector', 'btp']));
    const on = await setAiSwitch(
      t.db,
      parseSetAiSwitchArgs(['--company', id, '--doc-type', 'decompte', '--on', '--model', 'test-model', '--pack-version', '1.0.1', '--doc-sector', 'btp']),
    );
    expect(on).toEqual({ enabled: true, model: 'test-model', pack_version: '1.0.1', sector: 'btp' });
    const off = await setAiSwitch(t.db, parseSetAiSwitchArgs(['--company', id, '--doc-type', 'decompte', '--off']));
    expect(off).toEqual({ enabled: false, model: 'test-model', pack_version: '1.0.1', sector: 'btp' });
    const sectors = await t.asAdmin((q) => q<{ sector: string }>('SELECT sector FROM company_sectors WHERE company_id = $1', [id]));
    expect(sectors).toEqual([{ sector: 'btp' }]);
  });

  it('on without a model -> invalid_input and nothing written (one transaction with --sector)', async () => {
    const id = A.companyId;
    await expect(
      setAiSwitch(t.db, parseSetAiSwitchArgs(['--company', id, '--sector', 'negoce', '--doc-type', 'cps', '--on', '--pack-version', '1'])),
    ).rejects.toThrow('invalid_input');
    const r = await t.asAdmin((q) =>
      q(`SELECT 1 FROM company_sectors WHERE company_id = $1 AND sector = 'negoce' UNION ALL SELECT 1 FROM ai_doc_switches WHERE company_id = $1 AND doc_type = 'cps'`, [
        id,
      ]),
    );
    expect(r).toHaveLength(0);
  });

  it('unknown company -> not_found', async () => {
    await expect(setAiSwitch(t.db, parseSetAiSwitchArgs(['--company', randomUUID(), '--sector', 'btp']))).rejects.toThrow('not_found');
  });

  it('bad arguments refused before the database', () => {
    const id = randomUUID();
    for (const argv of [
      [],
      ['--company', 'nope', '--sector', 'btp'],
      ['--company', id],
      ['--company', id, '--sector', 'commun'],
      ['--company', id, '--sector', 'peche'],
      ['--company', id, '--doc-type', 'decompte'],
      ['--company', id, '--doc-type', 'decompte', '--on', '--off'],
      ['--company', id, '--doc-type', 'Décompte', '--on'],
      ['--company', id, '--on'],
      ['--company', id, '--sector', 'btp', '--model', 'm'],
      ['--company', id, '--doc-type', 'decompte', '--on', '--doc-sector', 'peche'],
      ['--company', id, '--doc-type', 'decompte', '--on', '--model'],
      ['--company', id, '--doc-type', 'decompte', '--on', '--colour', 'red'],
      ['--company', id, '--sector', 'btp', '--sector', 'negoce'],
    ]) {
      expect(() => parseSetAiSwitchArgs(argv), argv.join(' ')).toThrow('invalid_input');
    }
    expect(parseSetAiSwitchArgs(['--company', id, '--doc-type', 'cheque', '--off'])).toEqual({
      companyId: id,
      sector: null,
      docSwitch: { docType: 'cheque', enabled: false, model: null, packVersion: null, docSector: null },
      budgetMicroUsd: null,
      realCompany: false,
      note: null,
    });
  });

  it('tender agent V1 (0697): --real-company and --note go together, with a doc switch, the note 10-500 characters', () => {
    const id = randomUUID();
    const base = ['--company', id, '--doc-type', 'marches_veille', '--on', '--model', 'claude-haiku-5-5', '--pack-version', 'tags@1.1.0'];
    const note = 'premier client BTP réel après un run propre';
    expect(parseSetAiSwitchArgs([...base, '--real-company', '--note', `  ${note}  `])).toMatchObject({ realCompany: true, note });
    for (const argv of [
      [...base, '--real-company'],
      [...base, '--note', note],
      [...base, '--real-company', '--note', 'court'],
      [...base, '--real-company', '--note', 'x'.repeat(501)],
      ['--company', id, '--sector', 'btp', '--real-company', '--note', note],
      [...base, '--real-company', '--real-company', '--note', note],
    ]) {
      expect(() => parseSetAiSwitchArgs(argv), argv.join(' ')).toThrow('invalid_input');
    }
  });
});

describe('set-ai-switch --budget-usd (0140)', () => {
  it('parses USD to micro-USD, "default", refuses anything else', () => {
    const id = randomUUID();
    expect(parseSetAiSwitchArgs(['--company', id, '--budget-usd', '25']).budgetMicroUsd).toBe(25_000_000);
    expect(parseSetAiSwitchArgs(['--company', id, '--budget-usd', '2.50']).budgetMicroUsd).toBe(2_500_000);
    expect(parseSetAiSwitchArgs(['--company', id, '--budget-usd', 'default']).budgetMicroUsd).toBe('default');
    for (const v of ['-1', '1e3', 'abc', '2.505', '']) {
      expect(() => parseSetAiSwitchArgs(['--company', id, '--budget-usd', v]), v).toThrow('invalid_input');
    }
  });
  it('sets and resets the monthly budget', async () => {
    const id = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM companies LIMIT 1')))[0]!.id;
    await setAiSwitch(t.db, parseSetAiSwitchArgs(['--company', id, '--budget-usd', '25']));
    const row = () => t.asAdmin((q) => q<{ v: string }>('SELECT monthly_limit_micro_usd::text AS v FROM ai_budgets WHERE company_id = $1', [id]));
    expect(await row()).toEqual([{ v: '25000000' }]);
    await setAiSwitch(t.db, parseSetAiSwitchArgs(['--company', id, '--budget-usd', 'default']));
    expect(await row()).toEqual([]);
  });
});

describe('set-ai-switch --pack-version', () => {
  it('help says: the pack version string as printed by the sector-test report', () => {
    expect(SET_AI_SWITCH_USAGE).toMatch(/--pack-version/);
    expect(SET_AI_SWITCH_USAGE).toMatch(/sector-test report/);
    expect(SET_AI_SWITCH_USAGE).toContain('commun@1.2.0+btp@1.1.0');
  });
  it('accepts the pack version string', () => {
    const a = parseSetAiSwitchArgs(['--company', randomUUID(), '--doc-type', 'cps', '--on', '--model', 'm', '--pack-version', 'commun@1.2.0+btp@1.1.0']);
    expect(a.docSwitch?.packVersion).toBe('commun@1.2.0+btp@1.1.0');
  });
});
