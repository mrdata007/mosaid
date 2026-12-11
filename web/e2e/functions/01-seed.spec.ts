// Seeds the RH company with realistic volume through the real ops (48 employees, 3 sites, pay terms, 6 months of
// validated roll-call sheets) and writes the ids to a file the other specs read.
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { asRole, op } from './helpers';

export const SEEDED = join(tmpdir(), 'mosaid-ft-seeded.json');
const FIRST = ['Mohamed', 'Ahmed', 'Youssef', 'Hassan', 'Karim', 'Said', 'Omar', 'Rachid', 'Abdelkader', 'Mustapha', 'Hamid', 'Brahim', 'Driss', 'Jamal', 'Noureddine', 'Larbi'];
const LAST = ['Benali', 'El Amrani', 'Bouzidi', 'Idrissi', 'Tahiri', 'Alaoui', 'Chakir', 'Naciri', 'Ouazzani', 'Lahlou', 'Berrada', 'Skalli', 'Mansouri', 'Zniber', 'Kettani', 'Fassi-Fihri'];
const TRADES = ['Menuisier', 'Maçon', 'Électricien', 'Plombier', 'Peintre', 'Soudeur', 'Manœuvre', 'Chef d’équipe'];
const ribOf = (n: number) => {
  const body = `${String(10000000 + n).padStart(8, '0')}${String(n).padStart(14, '1')}`.slice(0, 22);
  const key = 97n - ((BigInt(body) * 100n) % 97n);
  return `${body}${String(key).padStart(2, '0')}`;
};

test('seed the RH company', async ({ browser }) => {
  test.setTimeout(600_000);
  const { page } = await asRole(browser, 'owner');
  await page.goto('/');
  await page.waitForFunction(() => /^[1-9][0-9]*$/.test(document.querySelector('#app')?.getAttribute('data-permissions') ?? ''));
  const ids: { id: string; name: string; kind: string }[] = [];
  for (let i = 0; i < 48; i++) {
    const kind = i % 3 === 0 ? 'permanent' : i % 3 === 1 ? 'journalier' : 'tacheron';
    const name = i === 7 ? 'Abdelmajid Ben Mohammed El Haddad Ould Sidi Abderrahmane Al Hassani' : `${FIRST[i % 16]} ${LAST[(i * 7) % 16]}${i >= 16 ? ` ${i}` : ''}`;
    const r = await op(page, 'workers.save', {
      displayName: name, facePhotoPath: 'placeholder:face', workerKind: kind, trade: TRADES[i % 8], hiredOn: `2026-0${1 + (i % 6)}-${String(1 + (i % 27)).padStart(2, '0')}`,
      idNumber: `BK${100000 + i * 37}`, cnssNumber: i % 9 === 4 ? null : `${100000000 + i * 1013}`,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    ids.push({ id: (r.body.data as { id: string }).id, name, kind });
  }
  // pay terms: first 40 get terms from January (mois for permanent, jour, heure)
  for (let i = 0; i < 40; i++) {
    const e = ids[i]!;
    const basis = e.kind === 'permanent' ? 'mois' : e.kind === 'journalier' ? 'jour' : 'heure';
    const amount = basis === 'mois' ? 450000 + i * 12345 : basis === 'jour' ? 20000 + i * 150 : 2500 + i * 10;
    const r = await op(page, 'payroll.pay_terms_set', {
      clientEventId: randomUUID(), employeeId: e.id, validFrom: '2026-01-01', payBasis: basis, amountCentimes: amount,
      timeSource: basis === 'mois' ? 'manual' : 'attendance', seniorityStart: '2026-01-01', cimrMember: i % 5 === 0, contractKind: i % 4 === 0 ? 'cdd' : 'cdi',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const f = await op(page, 'payroll.pay_facts_set', { clientEventId: randomUUID(), employeeId: e.id, validFrom: '2026-01-01', dependents: i % 4, maritalStatus: i % 2 ? 'marie' : 'celibataire', address: `${i + 1} Rue des Orangers, Casablanca`, payMethod: i % 3 === 0 ? 'especes' : 'virement' });
    expect(f.status, JSON.stringify(f.body)).toBe(200);
    if (i % 3 !== 0) {
      const rib = await op(page, 'payroll.rib_set', { clientEventId: randomUUID(), employeeId: e.id, rib: ribOf(i + 1) });
      expect(rib.status, JSON.stringify(rib.body)).toBe(200);
    }
  }
  // 3 sites, the chef is a member
  const state = (await import('./helpers')).state();
  const sites: { id: string; name: string }[] = [];
  for (const name of ['Villa Anfa — Casablanca', 'Résidence Les Orangers', 'Entrepôt Zenata Phase 2 avec un nom de chantier particulièrement long pour tester']) {
    const r = await op(page, 'chantiers.create', { clientEventId: randomUUID(), name });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const id = (r.body.data as { id: string }).id;
    sites.push({ id, name });
    const m = await op(page, 'chantiers.set_members', { projectId: id, members: [{ userId: state.userIds.chef_chantier!, role: 'chef' }] });
    expect(m.status, JSON.stringify(m.body)).toBe(200);
  }
  writeFileSync(SEEDED, JSON.stringify({ employees: ids, sites }));
});
