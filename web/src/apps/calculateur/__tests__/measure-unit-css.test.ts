// Function test 2026-12-11: beside the quantity box of « Mesures », the unit « pièces » broke in two (« pièc / es ») on a desktop.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('measure unit', () => {
  it('never wraps and keeps its width', () => {
    const css = readFileSync('src/apps/calculateur/calc.css', 'utf8');
    const rule = /\.o-calc-measure \.o-calc-unit\s*\{([^}]*)\}/.exec(css);
    expect(rule, 'rule for the unit inside a measure').not.toBeNull();
    expect(rule![1]).toContain('white-space: nowrap');
    expect(rule![1]).toContain('flex: none');
  });
});
