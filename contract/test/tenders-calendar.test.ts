// G9: tenders.calendar carries the server's urgency of every event (app.deadline_chip): daysLeft and the J-n colour.
// The web only draws them (ruling 5), so a row without them is refused by the contract.
import { describe, expect, it } from 'vitest';
import { tendersCalendar } from '../src/index.js';

const row = {
  kind: 'guarantee_release',
  tenderId: '00000000-0000-4000-8000-000000000001',
  guaranteeId: '00000000-0000-4000-8000-000000000002',
  reference: 'AO 21/2026',
  buyerName: 'Commune Test',
  stage: 'etude',
  day: '2026-12-18',
  at: null,
  local: null,
};

describe('tenders.calendar output (G9)', () => {
  it('each event has the server daysLeft (whole days, may be negative) and chip', () => {
    expect(tendersCalendar.output.parse([{ ...row, daysLeft: 8, chip: 'neutral' }])[0]).toMatchObject({ daysLeft: 8, chip: 'neutral' });
    expect(tendersCalendar.output.parse([{ ...row, daysLeft: -3, chip: 'grey' }])[0]!.chip).toBe('grey');
    expect(tendersCalendar.output.safeParse([row]).success).toBe(false);
    expect(tendersCalendar.output.safeParse([{ ...row, daysLeft: 1.5, chip: 'red' }]).success).toBe(false);
    expect(tendersCalendar.output.safeParse([{ ...row, daysLeft: 1, chip: 'blue' }]).success).toBe(false);
  });
});
