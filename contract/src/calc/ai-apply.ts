// Calculateur de devis, phase 4a (Mosaid IA): turns the lines a person KEPT into an ordinary calc.save patch. Pure code, no
// model: the proposal is only a list of labels, units and quantities, and the patch below has no money field (CalcPatch has none).
// The person's own rights and the usual writer rules (revision, freeze, bounds) apply when the patch is saved.
import type { CalcPatch } from '../ops/calc.js';
import type { z } from 'zod';
import type { CalcAiBordereauLine, CalcAiSuggestLine } from '../ops/calc-ai.js';

type Suggest = z.infer<typeof CalcAiSuggestLine>;
type Bordereau = z.infer<typeof CalcAiBordereauLine>;

/** The answers of a suggested template: only the variables the person kept, and the title. */
export function suggestPatch(kept: readonly Pick<Suggest, 'key' | 'qty'>[], title: string | null): CalcPatch {
  return {
    ...(title ? { title: title.slice(0, 160) } : {}),
    variables: kept.map((l) => ({ key: l.key, value: l.qty })),
  };
}

/** What the bordereau patch needs of the linked calculation (a CalcEstimate read). */
export interface BordereauBase {
  groups: readonly { id: string }[];
  sections: readonly { id: string; groupId: string | null; position: number; title: string; mode: 'lines' | 'per_unit'; priceNo: string | null; unit: string | null; qty: string | null }[];
}

/**
 * The kept lines of a bordereau proposal as a calc.save patch on the calculation linked to the tender: the section keeps its id (so it
 * stays linked to its tender line), its mode, price number, unit and position; only its title (the label), its group (when the
 * calculation has no lots: new groups made from the proposal) and, where the section's quantity is still blank (0), the model's
 * guessed quantity change. Never a new section, never a printed quantity, never money (CalcPatch has none).
 */
export function bordereauPatch(
  base: BordereauBase,
  groups: readonly { title: string }[],
  kept: readonly Bordereau[],
  newId: () => string,
): CalcPatch {
  const bySection = new Map(base.sections.map((s) => [s.id, s]));
  const rows = kept.filter((l) => bySection.has(l.section));
  const regroup = base.groups.length === 0;
  const used = regroup ? [...new Set(rows.map((l) => l.group).filter((g): g is number => g !== null && g < groups.length))].sort((a, b) => a - b) : [];
  const groupId = new Map(used.map((g) => [g, newId()]));
  return {
    ...(used.length ? { groups: { upsert: used.map((g, i) => ({ id: groupId.get(g)!, position: i + 1, title: groups[g]!.title.slice(0, 160) })), remove: [] } } : {}),
    sections: {
      upsert: rows.map((l) => {
        const s = bySection.get(l.section)!;
        const blank = s.qty === null || Number(s.qty) === 0;
        return {
          id: s.id,
          groupId: regroup && l.group !== null ? (groupId.get(l.group) ?? s.groupId) : s.groupId,
          position: s.position,
          // the label replaces the title only while the title is still the one the proposal saw (never over the person's own edit)
          title: l.label !== null && s.title === l.was ? l.label.slice(0, 160) : s.title,
          mode: s.mode,
          priceNo: s.priceNo ? s.priceNo.slice(0, 20) : null,
          unit: s.unit,
          qty: blank && l.qty !== null ? l.qty : s.qty,
        };
      }),
      remove: [],
    },
  };
}
