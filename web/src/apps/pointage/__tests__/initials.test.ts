import { describe, expect, it } from 'vitest';
import { initialsOf, tintOf } from '../initials';

describe('initials avatar', () => {
  it('takes the first letter of the first two words', () => {
    expect(initialsOf('Brahim Ouali')).toBe('BO');
    expect(initialsOf('  mustapha   idrissi ben ali ')).toBe('MI');
    expect(initialsOf('Hamid')).toBe('H');
    expect(initialsOf('')).toBe('');
  });
  it('works for Arabic names', () => {
    expect(initialsOf('محمد العلوي')).toBe('ما');
  });
  it('gives the same tint to the same name, always in range', () => {
    expect(tintOf('Brahim Ouali')).toBe(tintOf(' Brahim Ouali '));
    for (const n of ['A', 'محمد العلوي', 'Rachid Fassi', '']) expect(tintOf(n)).toBeLessThan(5);
  });
});
