// Journal action codes: every code the staff functions write has a French and an Arabic label (no raw key on screen),
// and the unlabelled ones fall back to readable words. Also the thousands separator of the counts.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import ar from '../../i18n/ar/admin.json';
import fr from '../../i18n/fr/admin.json';
import { humanizeAction } from '../auditAction';
import { formatCount } from '../format';

const MIGRATIONS = join(__dirname, '../../../../db/migrations');
const flat = (o: Record<string, Record<string, string>>) => Object.entries(o).flatMap(([a, m]) => Object.keys(m).map((b) => `${a}.${b}`));

describe('journal action labels', () => {
  it('every action code journalled by staff._audit( in the migrations has a French and an Arabic label', () => {
    const codes = new Set<string>();
    for (const f of readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql'))) {
      for (const m of readFileSync(join(MIGRATIONS, f), 'utf8').matchAll(/staff\._audit\([^;]*/g)) {
        for (const c of m[0].matchAll(/'([a-z_]+\.[a-z_.]+)'/g)) codes.add(c[1]!);
      }
    }
    expect(codes.size).toBeGreaterThan(20);
    const frCodes = new Set(flat(fr.auditAction));
    const arCodes = new Set(flat(ar.auditAction));
    expect([...codes].filter((c) => !frCodes.has(c))).toEqual([]);
    expect([...codes].filter((c) => !arCodes.has(c))).toEqual([]);
  });

  it('French and Arabic have the same codes', () => {
    expect(flat(ar.auditAction).sort()).toEqual(flat(fr.auditAction).sort());
  });

  it('the fallback is readable words, never the dotted key', () => {
    expect(humanizeAction('foo.bar_baz')).toBe('Foo bar baz');
    expect(humanizeAction('staff.pin_set')).not.toContain('.');
  });
});

describe('formatCount', () => {
  it('uses a narrow no-break space for thousands, not a dot', () => {
    expect(formatCount(3600)).toBe('3 600');
    expect(formatCount(12)).toBe('12');
    expect(formatCount(1234567)).toBe('1 234 567');
  });
});
