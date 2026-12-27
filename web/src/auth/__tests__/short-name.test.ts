import { describe, expect, it } from 'vitest';
import { shortName } from '../short-name';

describe('the name under a face', () => {
  it.each([
    ['Youssef Bakkali', 'Youssef'],
    ['عبد الرحيم بنعلي', 'عبد الرحيم'],
    ['Abdel Ilah Tazi', 'Abdel Ilah'],
    ['Abd El Kader Amrani', 'Abd El Kader'],
    ['El Mehdi Alaoui', 'El Mehdi'],
    ['Nour Eddine Fassi', 'Nour Eddine'],
    ['أبو بكر العلوي', 'أبو بكر'],
    ['Fatima Zahra Idrissi', 'Fatima'],
    ['  Salma  ', 'Salma'],
    ['Abd', 'Abd'],
  ])('%s -> %s', (name, shown) => {
    expect(shortName(name)).toBe(shown);
  });
});
