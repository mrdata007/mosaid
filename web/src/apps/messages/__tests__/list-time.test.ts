// The one exception to dd/mm/yyyy (DESIGN.md, Dates): the Messages lists.
import { describe, expect, it } from 'vitest';
import { listTime } from '../logic';

describe('the date of a row in the Messages lists', () => {
  const now = new Date('2026-12-27T15:00:00Z');
  it('today: the time', () => { expect(listTime('2026-12-27T09:05:00Z', now)).toMatch(/^\d{2}:05$/); });
  it('this year: day and month', () => { expect(listTime('2026-12-25T10:00:00Z', now)).toBe('25/12'); });
  it('another year: the full date', () => { expect(listTime('2025-12-25T10:00:00Z', now)).toBe('25/12/2025'); });
});
