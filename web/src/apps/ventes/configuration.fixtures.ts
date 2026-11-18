// units.list / units.save over one in-memory set (invented units): what the V8 Unités de mesure list and form
// read and write in unit tests and Playwright. A code already used answers 500 internal, as the API does today
// for the database's unique (company, code) (no dedicated error code yet: gaps V-28).
import { unitsList, unitsSave } from '@erp/contract';
import type { FixtureEntry } from '../../api/transport';
import { fixture } from '../../api/transport';
import type { Unit } from './configuration';

export function unitsServer(init: readonly Unit[]): { entries: FixtureEntry[]; units: Map<string, Unit> } {
  const units = new Map(init.map((u) => [u.id, { ...u }]));
  let next = 0;
  const save: FixtureEntry = {
    op: unitsSave,
    answer(body) {
      const input = body as { id?: string; code?: string; icon?: string | null };
      const code = input.code?.trim();
      if (code !== undefined && [...units.values()].some((u) => u.code === code && u.id !== input.id)) return { status: 500, body: { code: 'internal' } };
      if (input.id === undefined) {
        next += 1;
        const id = `00000000-0000-4000-8000-${String(870 + next).padStart(12, '0')}`;
        units.set(id, { id, code: code ?? '', icon: input.icon ?? null });
        return { status: 200, body: { data: { id } } };
      }
      const u = units.get(input.id);
      if (!u) return { status: 404, body: { code: 'not_found' } };
      units.set(u.id, { ...u, ...(code !== undefined ? { code } : {}), ...(input.icon !== undefined ? { icon: input.icon } : {}) });
      return { status: 200, body: { data: { id: u.id } } };
    },
  };
  return { entries: [fixture(unitsList, () => [...units.values()]), save], units };
}
