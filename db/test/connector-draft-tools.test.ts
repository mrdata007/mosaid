// 1310 / 1301 (#324): auth.connector_draft_tools and auth.connector_begin_draft are shared by two migrations. Section 6
// of 1310 is idempotent and its function body is the table-reading one, so the end state is the same in either order:
//   - as installed (1301 then 1310): the table holds the 4 older + 2 sales + 4 stock tools, the function reads the table;
//   - 1301 first (a fresh database with #324): the table already exists with the 4 older + 2 sales tools; 1310's
//     section then adds its 4 and leaves the others; the function body is unchanged;
//   - running the section again changes nothing.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
const OLDER = ['creer_demande_chantier', 'creer_demande_de_prix_brouillon', 'creer_devis_brouillon', 'proposer_facture_fournisseur'];
const STOCK = ['creer_fiche_partenaire_brouillon', 'creer_reception_brouillon', 'creer_transfert_brouillon', 'proposer_classement_document'];
const SALES = ['creer_facture_brouillon', 'proposer_encaissement_client'];

/** Section 6 of 1310 (the shared table, its rows and the function), up to the owners / grants section. */
const section = () => {
  const sql = readFileSync(join(import.meta.dirname, '..', 'migrations', '1310_ai_drafts.sql'), 'utf8').replace(/\r\n/g, '\n');
  const start = sql.indexOf('CREATE TABLE IF NOT EXISTS auth.connector_draft_tools');
  const end = sql.indexOf('-- 7. Owners and grants');
  expect([start > 0, end > start]).toEqual([true, true]);
  return sql.slice(start, end);
};
const tools = async () => (await t.asAdmin((q) => q<{ tool: string }>('SELECT tool FROM auth.connector_draft_tools ORDER BY tool'))).map((r) => r.tool);
const body = async () =>
  (await t.asAdmin((q) => q<{ src: string }>(`SELECT prosrc AS src FROM pg_proc WHERE oid = 'auth.connector_begin_draft(text, text, text[], text, text, text, integer, integer, integer, integer, integer, integer, integer)'::regprocedure`)))[0]!.src.replace(/\r\n/g, '\n');

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.db.close();
});

describe('auth.connector_draft_tools: 1301 and 1310 in either order', () => {
  it('1301 then 1310 (as installed): older, sales and stock tools; the function reads the table (no fixed list)', async () => {
    expect(await tools()).toEqual([...OLDER, ...STOCK, ...SALES].sort());
    const src = await body();
    expect(src).toContain('ARRAY(SELECT t.tool FROM auth.connector_draft_tools t ORDER BY t.tool)');
    expect(src).not.toMatch(/ARRAY\['creer_/);
  });

  it('running 1310 section 6 again changes nothing (idempotent)', async () => {
    const before = await body();
    await t.db.exec(section());
    expect(await tools()).toEqual([...OLDER, ...STOCK, ...SALES].sort());
    expect(await body()).toBe(before);
  });

  it('1310 over the state 1301 alone leaves (older + sales, none of 1310): the union, same function body', async () => {
    const before = await body();
    // The state 1301 alone leaves: its own rows, none of 1310's.
    await t.asAdmin((q) => q(`DELETE FROM auth.connector_draft_tools WHERE tool = ANY ($1::text[])`, [STOCK]));
    await t.asAdmin((q) => q(`INSERT INTO auth.connector_draft_tools (tool) VALUES ($1), ($2) ON CONFLICT DO NOTHING`, SALES));
    await t.db.exec(section());
    expect(await tools()).toEqual([...OLDER, ...STOCK, ...SALES].sort());
    expect(await body()).toBe(before);
  });

  it('1310 without 1301 (none of the sales rows): its section alone gives the older + stock tools and the same body', async () => {
    const before = await body();
    await t.asAdmin((q) => q(`DELETE FROM auth.connector_draft_tools WHERE tool = ANY ($1::text[])`, [[...SALES, ...STOCK]]));
    await t.db.exec(section());
    expect(await tools()).toEqual([...OLDER, ...STOCK].sort());
    expect(await body()).toBe(before);
  });
});
