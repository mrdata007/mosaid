// A fictitious CNSS préétabli (AFFEBDS file), built field by field from the spec's tables (docs/superpowers/specs/
// 2026-12-01-cnss-ebds-edi.md §2.1) and its worked example (§5): affiliate 2468107, period 202611, two invented people.
// Invented names, numbers and amounts only. Shared by the contract, db, api and web tests.

export interface FixturePerson {
  number: string;
  name: string;
  children: number;
  afToPay: number;
  afToDeduct: number;
}

export const FIXTURE_PEOPLE: FixturePerson[] = [
  { number: '123456785', name: 'ALAMI ZAKARIA', children: 2, afToPay: 30000, afToDeduct: 0 },
  { number: '150077249', name: 'BENNANI FATIMA', children: 0, afToPay: 0, afToDeduct: 0 },
];

const n = (v: number | bigint, w: number) => String(v).padStart(w, '0');
const a = (s: string, w: number) => s.padEnd(w, ' ').slice(0, w);

export interface FixtureOptions {
  affiliate?: string;
  period?: string;
  transferId?: string;
  people?: FixturePerson[];
  /** The company name in A01 (latin1 characters allowed: the CNSS may send accents). */
  companyName?: string;
  /** Break the A03 recap (its children total + 1). */
  badRecap?: boolean;
  eol?: '\n' | '\r\n';
}

/** The préétabli's lines (260 characters each). */
export function preetabliLines(o: FixtureOptions = {}): string[] {
  const aff = o.affiliate ?? '2468107';
  const per = o.period ?? '202611';
  const people = o.people ?? FIXTURE_PEOPLE;
  const lines = [
    a(`A00${o.transferId ?? '20261115000001'}A0`, 260),
    `A01${aff}${per}${a(o.companyName ?? 'ATELIER EXEMPLE SARL', 40)}${a('MENUISERIE ALUMINIUM', 40)}`
      + `${a('12 RUE FICTIVE QUARTIER INDUSTRIEL', 120)}${a('CASABLANCA', 20)}${a('20000', 6)}01${'20261115'}${'20261210'}`,
  ];
  let children = 0;
  let pay = 0;
  let ded = 0;
  let numbers = 0n;
  for (const p of people) {
    const net = p.afToPay - p.afToDeduct;
    lines.push(a(`A02${aff}${per}${p.number}${a(p.name, 60)}${n(p.children, 2)}${n(p.afToPay, 6)}${n(p.afToDeduct, 6)}${n(net, 6)}`, 260));
    children += p.children;
    pay += p.afToPay;
    ded += p.afToDeduct;
    numbers += BigInt(p.number);
  }
  lines.push(a(`A03${aff}${per}${n(people.length, 6)}${n(children + (o.badRecap ? 1 : 0), 6)}${n(pay, 12)}${n(ded, 12)}${n(pay - ded, 12)}`
    + `${n(numbers, 15)}`, 260));
  return lines;
}

/** The file's text (latin1: one character per byte), LF after every record like the CNSS's own. */
export function preetabliText(o: FixtureOptions = {}): string {
  const eol = o.eol ?? '\n';
  return preetabliLines(o).map((l) => l + eol).join('');
}
