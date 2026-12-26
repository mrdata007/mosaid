// G1 (UI review 2026-11-30): the column priority and the fit of a list to the room it has (views/list/fit.ts).
import { describe, expect, it } from 'vitest';
import type { LabelKey } from '../../../apps/registry';
import { columnNeeds, columnPriority, fitColumns, isFigure, isReference, keepsWhole, textWidth, type FitColumn } from '../fit';
import type { ColumnDef, Widget } from '../types';

type Row = Record<string, never>;
const col = (id: string, widget: Widget, more: Partial<ColumnDef<Row>> = {}): ColumnDef<Row> => ({
  id,
  labelKey: `x:${id}` as LabelKey,
  widget,
  value: () => null,
  ...more,
});
const fc = (id: string, priority: FitColumn['priority'], min: number, pref = min, more: Partial<FitColumn> = {}): FitColumn => ({
  id,
  priority,
  min,
  pref,
  defined: undefined,
  whole: false,
  ...more,
});

describe('column priority', () => {
  it('never hides the first column, hides money last and icons first', () => {
    expect(columnPriority(col('number', 'text'), 0)).toBe(0);
    expect(columnPriority(col('total', 'money', { emphasis: true }), 3)).toBe(1);
    // another amount beside the total (HT beside TTC, even summed) goes with the status, before any other column
    expect(columnPriority(col('ht', 'money', { groupSum: 'htCentimes' }), 2)).toBe(2);
    expect(columnPriority(col('status', 'badge'), 2)).toBe(2);
    expect(columnPriority(col('qty', 'number'), 2)).toBe(2);
    expect(columnPriority(col('name', 'text', { grow: true }), 1)).toBe(2);
    expect(columnPriority(col('ref', 'text'), 1)).toBe(3);
    expect(columnPriority(col('date', 'date'), 1)).toBe(3);
    expect(columnPriority(col('user', 'avatar'), 1)).toBe(4);
    expect(columnPriority(col('act', 'activity'), 1)).toBe(5);
    expect(columnPriority(col('pick', 'text', { narrowHide: true }), 1)).toBe(5);
  });

  it("a screen's own priority wins, except on the first column", () => {
    expect(columnPriority(col('unit', 'text', { priority: 5 }), 4)).toBe(5);
    expect(columnPriority(col('total', 'money', { priority: 4 }), 4)).toBe(4);
    expect(columnPriority(col('number', 'text', { priority: 5 }), 0)).toBe(0);
  });

  it('a date with its time may wrap between the two; each part stays whole', () => {
    const n = columnNeeds(col('date', 'date', { width: 146 }), { header: 'Date', sorted: false, texts: ['18/11/2026 09:09'] }, { fontPx: 14, pad: 10, grow: false });
    expect(n.min).toBe(textWidth('18/11/2026', 14) + 10);
    expect(n.pref).toBe(146);
  });

  it('keeps money, quantities, dates and phones whole; words wrap', () => {
    expect(['money', 'number', 'date', 'phone'].every((w) => keepsWhole(w as Widget))).toBe(true);
    expect(['text', 'badge', 'avatar', 'activity'].some((w) => keepsWhole(w as Widget))).toBe(false);
  });
});

describe('column needs', () => {
  const opts = { fontPx: 14, pad: 10, grow: false };
  const sample = (texts: string[], header = 'Total') => ({ header, sorted: false, texts });

  it('a money column is at least as wide as its longest amount, even past its reference width', () => {
    const long = '23 663 512,45 DH';
    const n = columnNeeds(col('total', 'money', { width: 100 }), sample(['1 200,00 DH', long]), opts);
    expect(n.min).toBe(textWidth(long, 14) + 10);
    expect(n.pref).toBe(n.min);
    // a measured width (what the browser drew) replaces the estimate
    expect(columnNeeds(col('total', 'money', { width: 100 }), sample([long]), { ...opts, measured: 131 }).min).toBe(131);
    // a wide reference width stays the wanted width
    expect(columnNeeds(col('total', 'money', { width: 200 }), sample(['1,00 DH']), opts)).toMatchObject({ pref: 200 });
  });

  it('reserves space for the buyer label and name together when folded into the supplier cell', () => {
    const buyer = col('buyer', 'avatar');
    const name = 'Samir Démo';
    const withLabel = columnNeeds(buyer, sample([name], 'Acheteur'), opts);
    const withoutLabel = columnNeeds(buyer, sample([name], ''), opts);
    expect(withLabel.piece).toBeGreaterThanOrEqual(withoutLabel.piece + textWidth('Acheteur', opts.fontPx));
    const long = columnNeeds(buyer, sample([name.repeat(20)], 'Acheteur'), opts);
    expect(long.piece).toBeLessThan(textWidth(name.repeat(20), opts.fontPx));
  });

  it('a name wraps on two lines: its floor is about half the text, never under the longest word', () => {
    const name = 'IT-0101 Carreau 60x60 gris anthracite';
    const n = columnNeeds(col('item', 'text', { grow: true }), sample([name], 'Article'), { ...opts, grow: true });
    expect(n.min).toBeLessThan(textWidth(name, 14));
    expect(n.min).toBeGreaterThanOrEqual(Math.ceil(textWidth(name, 14) / 2));
    expect(n.pref).toBeGreaterThan(n.min);
  });

  it('a text column with its own width wraps inside it, but its header still fits', () => {
    const n = columnNeeds(col('loc', 'text', { width: 90 }), sample(['Entrepôt principal / Allée B / Étagère 4'], 'Emplacement'), opts);
    expect(n.min).toBeLessThanOrEqual(Math.max(90, textWidth('Emplacement', 14, true) + 10));
    expect(n.pref).toBe(Math.max(90, n.min));
  });

  it('a header that cannot fit the reference width widens its column (two lines, whole words)', () => {
    const n = columnNeeds(col('pending', 'money', { width: 40 }), sample(['0,00 DH'], 'Effets en cours'), opts);
    expect(n.min).toBeGreaterThanOrEqual(textWidth('Effets', 14, true) + 10);
  });
});

describe('fitColumns', () => {
  const cols = [
    fc('number', 0, 100, 120, { defined: 120 }),
    fc('date', 3, 90, 90, { defined: 90, whole: true }),
    fc('customer', 2, 120, 240),
    fc('user', 4, 80, 120, { defined: 120 }),
    fc('total', 1, 130, 130, { defined: 110, whole: true }),
    fc('status', 2, 90, 110, { defined: 110 }),
  ];

  it('room unknown (not measured): every column, as the screen defines it', () => {
    const f = fitColumns(cols, 0, { restId: 'customer' });
    expect(f.shown).toEqual(cols.map((c) => c.id));
    expect(f.widths).toMatchObject({ number: 120, date: 90, customer: undefined, user: 120, total: 110, status: 110 });
  });

  it('room enough: the defined widths stay, money grows to its floor, the rest takes what is left', () => {
    const f = fitColumns(cols, 1200, { restId: 'customer' });
    expect(f.shown).toHaveLength(6);
    expect(f.widths).toEqual({ number: 120, date: 90, customer: undefined, user: 120, total: 130, status: 110 });
  });

  it('room short: the least important columns go first (people, then dates), money stays', () => {
    // floors: 100 + 90 + 120 + 80 + 130 + 90 = 610
    expect(fitColumns(cols, 600, { restId: 'customer' }).shown).toEqual(['number', 'date', 'customer', 'total', 'status']);
    expect(fitColumns(cols, 500, { restId: 'customer' }).shown).toEqual(['number', 'customer', 'total', 'status']);
    // only the record and its amount at last
    expect(fitColumns(cols, 240, { restId: 'customer' }).shown).toEqual(['number', 'total']);
  });

  it('kept columns share the room between their floor and their wanted width; nothing below its floor', () => {
    const f = fitColumns(cols, 650, { restId: 'customer' });
    expect(f.shown).toHaveLength(6);
    for (const c of cols) if (f.widths[c.id] !== undefined) expect(f.widths[c.id]).toBeGreaterThanOrEqual(c.min);
    const drawn = cols.reduce((s, c) => s + (f.widths[c.id] ?? 0), 0);
    // the rest column gets at least its floor
    expect(650 - drawn).toBeGreaterThanOrEqual(120);
  });

  it('equal priorities: the rightmost goes first', () => {
    const f = fitColumns([fc('a', 0, 100), fc('b', 3, 100), fc('c', 3, 100)], 250);
    expect(f.shown).toEqual(['a', 'b']);
  });

  it('the browser found the table still too wide: one more column goes per step', () => {
    expect(fitColumns(cols, 1200, { extraHidden: 1 }).shown).not.toContain('user');
    expect(fitColumns(cols, 1200, { extraHidden: 2 }).shown).toEqual(['number', 'customer', 'total', 'status']);
    // never the first column, whatever the steps
    expect(fitColumns(cols, 1200, { extraHidden: 99 }).shown).toEqual(['number']);
  });

  it('a pinned kept-whole column gets its floor even without a defined width', () => {
    const list = [fc('name', 0, 100), fc('amount', 1, 140, 140, { whole: true }), fc('note', 3, 80)];
    expect(fitColumns(list, 800, { restId: 'name' }).widths.amount).toBeUndefined();
    expect(fitColumns(list, 800, { restId: 'name', pinned: new Set(['amount']) }).widths.amount).toBe(140);
  });

  it('a share of the room when the free columns would fall under their floor', () => {
    const list = [fc('name', 0, 200, 300), fc('a', 2, 150, 200, { defined: 200 }), fc('b', 2, 150, 200, { defined: 200 })];
    // as defined, name would get 600 - 400 = 200 (its floor): kept
    expect(fitColumns(list, 600, { restId: 'name' }).widths).toEqual({ name: undefined, a: 200, b: 200 });
    // at 550 it would get 150 < 200: every column takes a share instead
    const f = fitColumns(list, 550, { restId: 'name' });
    expect(f.widths.a).toBeLessThan(200);
    expect(550 - (f.widths.a! + f.widths.b!)).toBeGreaterThanOrEqual(200);
  });
});

describe('badges', () => {
  it("a pill never breaks inside a word: its floor passes the screen's narrow width", () => {
    const opts = { fontPx: 14, pad: 10, grow: false };
    const n = columnNeeds(col('status', 'badge', { width: 78 }), { header: 'Statut', sorted: false, texts: ['Brouillon', 'Validé'] }, opts);
    expect(n.min).toBeGreaterThan(78);
    expect(n.min).toBeGreaterThanOrEqual(textWidth('Brouillon', 12, true) + 38 + 10);
  });
});

describe('ties', () => {
  it("of equal priorities the later in the screen's definition goes first, whatever the drawn order", () => {
    // the phone draws the status second; the product (defined before it) stays
    const drawn = [fc('date', 0, 120), fc('status', 2, 80, 80, { order: 8 }), fc('product', 2, 100, 100, { order: 2 })];
    expect(fitColumns(drawn, 230).shown).toEqual(['date', 'product']);
  });
});

describe('two lines at most', () => {
  /** Greedy wrapping as the browser does, with the estimate's widths: how many lines a text takes at `width`. */
  const lines = (text: string, width: number) => {
    let n = 1;
    let line = '';
    for (const word of text.split(' ')) {
      const next = line ? `${line} ${word}` : word;
      if (line && textWidth(next, 14, true) > width) {
        n++;
        line = word;
      } else line = next;
    }
    return n;
  };

  it('a name drawn at its floor never takes a third line', () => {
    const names = ['IT-0101 Carreau 60x60 gris', 'Établissements Ben Salah et Fils Import Export', 'Quincaillerie Derb Omar', 'Cuisine sur mesure pour la villa Anfa'];
    for (const name of names) {
      const n = columnNeeds(col('item', 'text', { grow: true, strong: true }), { header: 'Article', sorted: false, texts: [name] }, { fontPx: 14, pad: 10, grow: true });
      expect(lines(name, n.min - 10), name).toBeLessThanOrEqual(2);
    }
  });
});

describe('refill', () => {
  it('a wide name going does not take the narrow amount with it', () => {
    // Portefeuille on a phone (240 px): date 110, status 127, partner 162, amount 95
    // the phone draws the status second; in the definition: date 0, partner 3, amount 8, status 9
    const list = [fc('dueDate', 0, 110, 110, { order: 0 }), fc('status', 2, 127, 127, { order: 9 }), fc('partner', 2, 162, 162, { order: 3 }), fc('amount', 2, 95, 95, { order: 8 })];
    // status, amount, then partner go; the amount fits again beside the date
    expect(fitColumns(list, 240).shown).toEqual(['dueDate', 'amount']);
  });

  it('the browser corrections still take one more column each', () => {
    const list = [fc('a', 0, 100), fc('b', 2, 50), fc('c', 3, 50)];
    expect(fitColumns(list, 300).shown).toEqual(['a', 'b', 'c']);
    expect(fitColumns(list, 300, { extraHidden: 1 }).shown).toEqual(['a', 'b']);
  });
});

describe('values said under the record', () => {
  it('the first column becomes as wide as the widest piece of the columns that went', () => {
    // a short number (64 px) and an amount (110 px whole) that does not fit: the amount is said under the number
    const list = [fc('number', 0, 64, 64, { piece: 0 }), fc('status', 2, 120, 120, { piece: 120 }), fc('amount', 2, 110, 110, { whole: true, piece: 110 })];
    const f = fitColumns(list, 200);
    expect(f.shown).not.toContain('status');
    expect(f.floors.number).toBeGreaterThanOrEqual(120);
    const drawn = f.shown.reduce((s, id) => s + f.floors[id]!, 0);
    expect(drawn).toBeLessThanOrEqual(200);
  });

  it('a column with nothing to say under the record (a star, a drag handle) asks nothing of the first column', () => {
    const list = [fc('number', 0, 64), fc('star', 5, 40, 40, { piece: 0 }), fc('total', 1, 100, 100, { piece: 100 })];
    const f = fitColumns(list, 170);
    expect(f.shown).toEqual(['number', 'total']);
    expect(f.floors.number).toBe(64);
  });
});

describe('no-break spaces', () => {
  it('an amount written in a text column (no-break spaces) is one word: the floor holds it whole', () => {
    const amount = '6\u202f000,00\u00a0DH';
    const n = columnNeeds(col('caution', 'text', { width: 60 }), { header: 'Caution', sorted: false, texts: [amount] }, { fontPx: 14, pad: 10, grow: false });
    expect(n.min).toBeGreaterThanOrEqual(textWidth(amount, 14) + 10);
    // said under the record, it asks the first column for the same
    expect(n.piece).toBe(n.min);
  });
});

describe("the record's own column (UI audit MOS-UI-001)", () => {
  it('never goes under ~7 em, even with a short reference and a narrow reference width', () => {
    const opts = { fontPx: 14, pad: 10, grow: false };
    const sample = { header: 'Réf.', sorted: false, texts: ['F-221'] };
    expect(columnNeeds(col('number', 'text', { width: 70 }), sample, { ...opts, identity: true }).min).toBeGreaterThanOrEqual(96);
    // another short column may be narrower
    expect(columnNeeds(col('ref', 'text', { width: 70 }), sample, opts).min).toBeLessThan(96);
  });
});

describe('a date, a number or an amount never breaks inside', () => {
  it('tells a figure from words, whatever the column is called', () => {
    for (const figure of ['23/01/2027', '1 740,00 DH', '-12,5 %', '12:30', '32']) expect(isFigure(figure)).toBe(true);
    for (const words of ['FA-2026-0001', 'il y a 4 jours', '3 pièces', '']) expect(isFigure(words)).toBe(false);
    // a reference is one piece too: a bold one must not break at its hyphens
    for (const ref of ['FA-2026-0001', 'BCF-2026-0002', 'TEST-FACT-2']) expect(isReference(ref)).toBe(true);
    for (const words of ['Sous-traitance', 'DV 2026', 'il y a 4 jours', '']) expect(isReference(words)).toBe(false);
  });
});
