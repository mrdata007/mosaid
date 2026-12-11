// Function test 2026-12-11: in « Ordre de virement » the RIB box and « Enregistrer le RIB » overlapped the next cells because
// .o-pf-rib had no style. The cell content must wrap inside its own cell. (Pixel check: e2e/functions-compta/m3-bank.spec.ts.)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('lettres à la banque RIB cell', () => {
  it('.o-pf-rib is a wrapping flex box and its input can shrink', () => {
    const css = readFileSync(join(process.cwd(), 'src/apps/comptabilite/portfolio.css'), 'utf8');
    expect(css).toMatch(/\.o-pf-rib\s*\{[^}]*display:\s*flex[^}]*flex-wrap:\s*wrap/s);
    expect(css).toMatch(/\.o-pf-rib \.o-field__input\s*\{[^}]*min-inline-size:\s*0/s);
  });
});
