import { expect, it } from 'vitest';
import { examplePrice } from '../settings';

it('shows the 100 DH example in centimes for either pricing basis', () => {
  expect(examplePrice('margin', '20')).toBe(12500);
  expect(examplePrice('markup', '20')).toBe(12000);
  expect(examplePrice('markup', '12,5')).toBe(11250);
  expect(examplePrice('margin', '0')).toBe(10000);
});

it('hides invalid examples', () => {
  expect(examplePrice('margin', '96')).toBeNull();
  expect(examplePrice('markup', '')).toBeNull();
});
