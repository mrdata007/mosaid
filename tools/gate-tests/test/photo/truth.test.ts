import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadCatalog, loadTruth } from '../../src/photo/truth.js';

function tmpCsv(content: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'gate-tests-'));
  const file = join(dir, 'f.csv');
  writeFileSync(file, content, 'utf8');
  return file;
}

describe('loadTruth', () => {
  it('groups rows by photo', () => {
    const file = tmpCsv(
      'photo,item_code,quantity,unit\np1.jpg,A,3,piece\np1.jpg,B,2,box\np2.jpg,A,1,piece\n',
    );
    const truth = loadTruth(file);
    expect(truth).toHaveLength(2);
    const p1 = truth.find((t) => t.photo === 'p1.jpg');
    expect(p1?.lines).toEqual([
      { item_code: 'A', quantity: 3, unit: 'piece' },
      { item_code: 'B', quantity: 2, unit: 'box' },
    ]);
    expect(truth.find((t) => t.photo === 'p2.jpg')?.lines).toHaveLength(1);
  });

  it('throws an Error naming the row for a non-numeric quantity', () => {
    const file = tmpCsv('photo,item_code,quantity,unit\np1.jpg,A,3,piece\np1.jpg,B,two,box\n');
    expect(() => loadTruth(file)).toThrow(/row 3/);
  });
});

describe('loadCatalog', () => {
  it('reads code,name_fr,unit', () => {
    const file = tmpCsv('code,name_fr,unit\nA,Planche hêtre,piece\n');
    expect(loadCatalog(file)).toEqual([{ code: 'A', name_fr: 'Planche hêtre', unit: 'piece' }]);
  });

  it('throws when a required column is missing', () => {
    const file = tmpCsv('code,name_fr\nA,Planche\n');
    expect(() => loadCatalog(file)).toThrow(/unit/);
  });
});
