// Calculateur de devis, phase 2d (1421): the CRM link and the Accueil tiles. Every rule is in the database functions
// (rights, row rule, plan gating by the op's CRM prefix, replay).
//   opportunities.create_calc   prepares its parameters exactly like calc.create, inside the caller's transaction: the
//                               card's customer and title come from app.opportunity_calc_seed (rights checked there, a
//                               lost card refused), the rows from the template; the client sends neither a customer nor
//                               a title. app.opportunity_create_calc then runs app.calc_create (untouched) and links it.
//   opportunities.calcs         the card's calculations, status computed from the live quote.
//   calc.stats                  the tiles of the Accueil, computed at read time.
import { calcStats, instantiateTemplate, opportunitiesCalcs, opportunitiesCreateCalc, type TemplateForCreate } from '@erp/contract';
import { registerOp, type RegistryEntry } from '../op-registry.js';
import { idOf } from '../rows.js';
import { stableId } from './calc.js';

const one = (col: string) => (rows: Record<string, unknown>[]) => rows[0]?.[col] as never;

export const CALC_CRM_ENTRIES: readonly RegistryEntry[] = [
  registerOp(opportunitiesCalcs, {
    sql: 'SELECT app.opportunity_calcs($1) AS v',
    params: (i) => [i.opportunityId],
    guard: { allOf: ['crm.view', 'calc.use'] },
    map: one('v'),
  }),
  registerOp(opportunitiesCreateCalc, {
    sql: 'SELECT app.opportunity_create_calc($1, $2, $3::jsonb, $4::jsonb, $5::jsonb)::text AS id',
    async prepare(i, ctx) {
      const seed = (await ctx.conn.query<{ v: { customerId: string | null; title: string } }>('SELECT app.opportunity_calc_seed($1) AS v', [i.opportunityId]))[0]!.v;
      const tpl = await ctx.conn.query<{ v: TemplateForCreate }>('SELECT app.calc_template_for_create($1) AS v', [i.templateKey]);
      const rows = instantiateTemplate(tpl[0]!.v, { title: seed.title, customerId: seed.customerId, origin: 'calculateur', lang: i.lang }, (n: number) => stableId(i.clientEventId, n));
      const meta = { ...rows.meta, customerId: seed.customerId, origin: 'calculateur' };
      return [i.clientEventId, i.opportunityId, JSON.stringify(meta), JSON.stringify(rows.patch), JSON.stringify(rows.quantities)];
    },
    guard: { allOf: ['crm.manage', 'calc.use'] },
    map: idOf,
  }),
  registerOp(calcStats, { sql: 'SELECT app.calc_stats() AS v', params: () => [], guard: { permission: 'calc.use' }, map: one('v') }),
];
