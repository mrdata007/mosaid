// Calculateur de devis, phase 2d (migration 1421): the CRM link and the Accueil tiles (architecture 2026-12-05 v2, 8.2
// and 9.2 rows CRM and Accueil/dashboards).
//   opportunities.create_calc   « Calculer » on a card: a new calculation with the card's customer and title, linked to
//                               the card. crm.manage + the card's row rule + calc.use. Named under the CRM prefix, so it
//                               inherits the Pro plan (no gating code of its own). A lost card is refused.
//   opportunities.calcs         the card's calculations and their quote. crm.view + calc.use. The status is computed
//                               from the live quote (never typed twice); the price only with calc.price.
//   calc.stats                  the Accueil tiles, computed at read time. calc.use: counts only; calc.price: amounts too.
//                               Margins are phase 3. No « à chiffrer » figure: no such field exists.
// Won / lost stays CRM's own action: nothing here moves a card. None of these ops is connector-safe or reaches the AI.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { CalcCard } from './calc.js';
import { Id, IdAnswer } from './common.js';

/** One calculation of a card: the usual card plus the number of its quote (sales.view, else null). */
export const OpportunityCalc = CalcCard.extend({ quoteNumber: z.string().nullable() });
export type OpportunityCalc = z.infer<typeof OpportunityCalc>;

export const opportunitiesCalcs = defineOp({
  name: 'opportunities.calcs',
  input: z.strictObject({ opportunityId: Id }),
  output: z.array(OpportunityCalc),
});

/**
 * « Calculer »: the calculation is built from the chosen template (the API reads it), with the card's customer and title.
 * Replay-safe on clientEventId. Refused: an unknown or invisible card (404), a lost card (409 invalid_transition).
 */
export const opportunitiesCreateCalc = defineOp({
  name: 'opportunities.create_calc',
  input: z.strictObject({
    clientEventId: Id,
    opportunityId: Id,
    templateKey: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/).default('libre'),
    lang: z.enum(['fr', 'ar']).default('fr'),
  }),
  output: IdAnswer,
});

const Count = z.number().int().min(0);
const Bp = z.number().int().min(0).max(10000);

/**
 * calc.use. The latest version of every job counts once. open = draft or quote still a draft; waiting = quote sent;
 * won / lost = quote accepted / refused in the last 12 months; winRate = won / decided (null while nothing is decided), by count and, with
 * calc.price, by amount (the quotes' HT). Every amount is null without calc.price.
 */
export const calcStats = defineOp({
  name: 'calc.stats',
  input: z.strictObject({}),
  output: z.strictObject({
    total: Count,
    openCount: Count,
    waitingCount: Count,
    wonCount: Count,
    lostCount: Count,
    decidedCount: Count,
    /** won / lost / decided and the win rates count the answers of the last windowMonths months (12). */
    windowMonths: z.number().int().min(1),
    winRateBp: Bp.nullable(),
    waitingCentimes: z.number().int().nullable(),
    wonCentimes: z.number().int().nullable(),
    decidedCentimes: z.number().int().nullable(),
    winRateAmountBp: Bp.nullable(),
  }),
});

export const CALC_CRM_OPS = [opportunitiesCalcs, opportunitiesCreateCalc, calcStats] as const;
