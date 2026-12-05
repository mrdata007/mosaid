// Calculateur de devis, shipped data (architecture 3.1, 3.3, 3.4, 8.3 tests 4 and 12):
//   - every template file passes CalcTemplateV1; every label has FR and AR; tags within commun + the industry list;
//     the database holds exactly the files (1406); formulas parse; rates named; Mosaid IA never transliterated
//   - every reference value has a source; masses recomputed from the dimensions and checked against published masses
//   - no shipped price anywhere (Ali 2026-12-05: the clients fill in every price): no price table, no DH in a template
//   - app._price_from_cost equals the formula of app.tender_line_price_from_estimate (0068) and
//     app.create_quote_from_estimate (0028) on shared vectors; mode switch keeps the price; rate bounds per mode
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CALC_INDUSTRIES, CALC_TEMPLATE_TAGS, CalcTemplateV1, COMPANY_INDUSTRIES, parseFormula } from '@erp/contract';
import { createTestDb, type TestDb } from '../../db/src/testing.js';

const seed = fileURLToPath(new URL('../../db/seed/', import.meta.url));
const read = (dir: string) => readdirSync(join(seed, dir)).filter((f) => f.endsWith('.json')).sort().map((f) => ({ f, d: JSON.parse(readFileSync(join(seed, dir, f), 'utf8')) as Record<string, unknown> }));
const templates = read('calc-templates');
const libraries = read('calc-libraries');
let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.db.close();
});

/** Every {fr, ar} pair in a JSON tree. */
function bilinguals(x: unknown, out: { fr: unknown; ar: unknown }[] = []): { fr: unknown; ar: unknown }[] {
  if (Array.isArray(x)) x.forEach((v) => bilinguals(v, out));
  else if (x && typeof x === 'object') {
    const o = x as Record<string, unknown>;
    if ('fr' in o || 'ar' in o) out.push({ fr: o.fr, ar: o.ar });
    Object.values(o).forEach((v) => bilinguals(v, out));
  }
  return out;
}

describe('starter templates', () => {
  it('ten files: the six starters (1406) and the four of phase 2a (1416: second œuvre, peinture, menuiserie, transport)', () => {
    expect(templates.map((x) => x.d.key).sort()).toEqual([
      'atelier_fabrication', 'btp_gros_oeuvre', 'btp_second_oeuvre', 'charpente_metallique', 'libre', 'menuiserie', 'negoce', 'peinture', 'services', 'transport_logistique',
    ]);
  });

  it('phase 2a: each new template is tagged with its onboarding industry; every library a line picks exists with that row code', () => {
    const tags = Object.fromEntries(templates.map((x) => [x.d.key as string, x.d.industries as string[]]));
    expect(tags.btp_second_oeuvre).toEqual(['btp_second_oeuvre']);
    expect(tags.peinture).toEqual(['peinture', 'btp_second_oeuvre']);
    expect(tags.menuiserie).toEqual(['menuiserie']);
    expect(tags.transport_logistique).toEqual(['transport_logistique']);
    for (const { d } of templates) {
      for (const s of (d as { sections: { lines: { key: string; library?: string; libraryRow?: string }[] }[] }).sections) {
        for (const l of s.lines) {
          if (!l.library) continue;
          const lib = libraries.find((x) => x.d.key === l.library);
          expect([l.key, lib !== undefined]).toEqual([l.key, true]);
          expect([l.key, (lib!.d.rows as { code: string }[]).some((r) => r.code === l.libraryRow)]).toEqual([l.key, true]);
        }
      }
    }
  });

  for (const { f, d } of templates) {
    it(`${f}: schema, FR + AR everywhere, known tags, formulas parse, rates declared, no transliterated brand`, () => {
      const tpl = CalcTemplateV1.parse(d);
      for (const b of bilinguals(d)) {
        expect(typeof b.fr === 'string' && b.fr.trim() !== '').toBe(true);
        expect(typeof b.ar === 'string' && /[؀-ۿ]/.test(b.ar as string)).toBe(true);
      }
      for (const tag of tpl.industries) expect(CALC_TEMPLATE_TAGS).toContain(tag);
      expect(tpl.industries).not.toContain('autre');
      const rateKeys = new Set(tpl.rates.map((r) => r.key));
      for (const s of tpl.sections) {
        for (const l of s.lines) {
          if (l.formula) expect(() => parseFormula(l.formula!)).not.toThrow();
          if (l.rate) expect([l.key, rateKeys.has(l.rate)]).toEqual([l.key, true]);
          if (l.kind === 'percent') expect([l.key, l.costCategory !== undefined, l.qty, l.formula]).toEqual([l.key, true, undefined, undefined]);
          expect(l.qty !== undefined && l.formula !== undefined).toBe(false);
        }
      }
      // « Mosaid » stays in Latin letters in Arabic text
      expect(JSON.stringify(d)).not.toMatch(/موزايد|موسايد|مصايد/);
    });
  }

  it('the database holds exactly the shipped files (1406 and 1416), shipped rows have no company', async () => {
    const rows = await t.asAdmin((q) => q<{ key: string; body: unknown; industries: string[]; company_id: string | null }>(
      'SELECT key, body, industries, company_id FROM calc_templates WHERE company_id IS NULL ORDER BY key'));
    expect(rows.map((r) => r.key)).toEqual(templates.map((x) => x.d.key as string).sort());
    for (const r of rows) {
      const file = templates.find((x) => x.d.key === r.key)!.d;
      expect(r.body).toEqual(file);
      expect(r.industries).toEqual(file.industries);
    }
  });

  it('the industry list is the onboarding list (1370 COMPANY_INDUSTRIES) without autre', () => {
    expect([...CALC_INDUSTRIES]).toEqual(COMPANY_INDUSTRIES.filter((x) => x !== 'autre'));
  });
});

describe('reference tables', () => {
  it('every shipped library and row names its source; the database holds the files', async () => {
    for (const { d } of libraries) expect(typeof d.source === 'string' && (d.source as string).length > 40).toBe(true);
    const db = await t.asAdmin((q) => q<{ key: string; n: number; missing: number }>(
      `SELECT l.key, count(r.id)::int AS n, count(*) FILTER (WHERE r.source IS NULL OR btrim(r.source) = '')::int AS missing
         FROM calc_libraries l JOIN calc_library_rows r ON r.library_id = l.id WHERE l.company_id IS NULL GROUP BY l.key ORDER BY l.key`));
    expect(db).toEqual(libraries.map(({ d }) => ({ key: d.key, n: (d.rows as unknown[]).length, missing: 0 })).sort((a, b) => String(a.key).localeCompare(String(b.key))));
  });

  const steel = libraries.find((x) => x.d.key === 'steel_profiles')!.d as { license: { copyright: string }; rows: { code: string; family: string; dims: Record<string, string>; values: Record<string, string> }[] };
  const round = (x: number, dp: number) => (Math.round(x * 10 ** dp + 1e-9) / 10 ** dp).toFixed(dp);

  it('steel: masses recomputed from the dimensions (A x 0,00785) for every row; the MIT notice is kept', () => {
    expect(steel.license.copyright).toBe('Copyright (c) 2026 Adam Koudelka');
    for (const r of steel.rows) {
      const n = (k: string) => Number(r.dims[k]);
      let a: number;
      if (r.family === 'UPN') {
        const out = n('b') - n('tw');
        a = n('h') * n('tw') + 2 * out * (n('tf') + (n('slope_pct') / 100) * (out / 2 - n('x_tf'))) + 2 * (1 - Math.PI / 4) * (n('r1') ** 2 - n('r2') ** 2);
      } else if (r.family === 'L') {
        a = n('t') * (2 * n('b') - n('t')) + (1 - Math.PI / 4) * (n('r1') ** 2 - 2 * n('r2') ** 2);
      } else {
        a = 2 * n('b') * n('tf') + (n('h') - 2 * n('tf')) * n('tw') + (4 - Math.PI) * n('r') ** 2;
      }
      expect([r.code, r.values.kg_m]).toEqual([r.code, round(a * 0.00785, r.family === 'L' ? 2 : 1)]);
    }
  });

  it('steel: published masses (EN 10365 / EN 10056 tables, kg/m) per series', () => {
    const published: Record<string, string> = {
      'IPE 80': '6.0', 'IPE 200': '22.4', 'IPE 300': '42.2', 'IPE 400': '66.3',
      'HEA 100': '16.7', 'HEA 200': '42.3', 'HEA 300': '88.3',
      'HEB 100': '20.4', 'HEB 200': '61.3', 'HEB 300': '117.0',
      'UPN 100': '10.6', 'UPN 200': '25.3', 'UPN 300': '46.2',
      'L 50x50x5': '3.77', 'L 100x100x10': '15.04',
    };
    const got = Object.fromEntries(steel.rows.filter((r) => r.code in published).map((r) => [r.code, r.values.kg_m]));
    expect(got).toEqual(published);
    const paint = Object.fromEntries(steel.rows.filter((r) => ['IPE 200', 'HEA 200'].includes(r.code)).map((r) => [r.code, r.values.m2_m]));
    expect(paint).toEqual({ 'IPE 200': '0.768', 'HEA 200': '1.136' });
  });

  it('plates and rebar recomputed from the steel density', () => {
    const plates = libraries.find((x) => x.d.key === 'steel_plates')!.d as { rows: { values: Record<string, string> }[] };
    for (const r of plates.rows) expect(r.values.kg_m2).toBe((Number(r.values.epaisseur_mm) * 7.85).toFixed(2));
    const rebar = libraries.find((x) => x.d.key === 'rebar')!.d as { rows: { values: Record<string, string> }[] };
    for (const r of rebar.rows) expect(r.values.kg_m).toBe(round((Math.PI * Number(r.values.diametre_mm) ** 2) / 4 * 0.00785, 3));
    expect(rebar.rows.map((r) => r.values.kg_m).slice(1, 4)).toEqual(['0.395', '0.617', '0.888']);
  });
});

describe('no shipped price', () => {
  it('no price table, no amount in any template or reference table', async () => {
    const rows = await t.asAdmin((q) => q<{ n: string }>(`SELECT count(*)::text AS n FROM pg_class WHERE relname = 'calc_rate_hints'`));
    expect(rows[0]!.n).toBe('0');
    for (const { f, d } of [...templates, ...libraries]) expect([f, /centimes|amount|prix_dh|dh_/i.test(JSON.stringify(d))]).toEqual([f, false]);
    const shipped = await t.asAdmin((q) => q<{ n: string }>('SELECT count(*)::text AS n FROM calc_library_rows WHERE company_id IS NULL AND unit_cost_centimes IS NOT NULL'));
    expect(shipped[0]!.n).toBe('0');
  });
});

describe('price from cost', () => {
  it('app._price_from_cost equals the existing formula (0068 tender line, 0028 quote from estimate) on shared vectors', async () => {
    const bodies = await t.asAdmin((q) => q<{ src: string }>(`SELECT prosrc AS src FROM pg_proc WHERE proname IN ('tender_line_price_from_estimate', 'create_quote_from_estimate')`));
    expect(bodies).toHaveLength(2);
    for (const b of bodies) {
      expect(b.src).toContain('app._price_from_cost(est.total_centimes, p_margin_bp)');
      expect(b.src).not.toContain('* 10000 / (10000 - p_margin_bp))');
    }
    const vectors: [number, number][] = [[0, 0], [1, 0], [1, 5000], [3, 3333], [100000, 2000], [123457, 1500], [99999999, 9500], [1430000, 2500], [790272, 2000], [621810, 2000]];
    for (const [cost, m] of vectors) {
      const rows = await t.asAdmin((q) => q<{ a: string; b: string }>(
        'SELECT app._price_from_cost($1, $2)::text AS a, round($1::bigint::numeric * 10000 / (10000 - $2::integer))::bigint::text AS b', [cost, m]));
      expect([cost, m, rows[0]!.a]).toEqual([cost, m, rows[0]!.b]);
    }
  });

  it('mode switch keeps the price (nearest bp) and the rate bounds per mode', async () => {
    const r = await t.asAdmin((q) => q<{ k: number; m: number; ok1: boolean; ok2: boolean; ok3: boolean; ok4: boolean }>(
      `SELECT app._calc_convert_rate(2000, 'markup') AS k, app._calc_convert_rate(2500, 'margin') AS m,
              app._calc_rate_ok(9500, 'margin') AS ok1, app._calc_rate_ok(9501, 'margin') AS ok2,
              app._calc_rate_ok(100000, 'markup') AS ok3, app._calc_rate_ok(100001, 'markup') AS ok4`));
    expect(r[0]).toEqual({ k: 2500, m: 2000, ok1: true, ok2: false, ok3: true, ok4: false });
    // 20 % margin on 1 000,00 = 1 250,00 = 25 % mark-up
    const p = await t.asAdmin((q) => q<{ a: string; b: string }>(`SELECT app._calc_price(100000, 'margin', 2000)::text AS a, app._calc_price(100000, 'markup', 2500)::text AS b`));
    expect(p[0]).toEqual({ a: '125000', b: '125000' });
  });
});
