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

/**
 * The kept bordereau lines as one section per priced line (mode per_unit: a bordereau price with its sous-détail to fill in
 * later), grouped as the proposal grouped them (only the groups that keep a line). `removeSectionIds` are the sections of the
 * blank calculation the lines replace. Positions follow the proposal's order.
 */
export function bordereauPatch(
  groups: readonly { title: string }[],
  kept: readonly Bordereau[],
  removeSectionIds: readonly string[],
  newId: () => string,
): CalcPatch {
  const used = [...new Set(kept.map((l) => l.group).filter((g): g is number => g !== null && g < groups.length))].sort((a, b) => a - b);
  const groupId = new Map(used.map((g) => [g, newId()]));
  return {
    groups: { upsert: used.map((g, i) => ({ id: groupId.get(g)!, position: i + 1, title: groups[g]!.title.slice(0, 160) })), remove: [] },
    sections: {
      upsert: kept.map((l, i) => ({
        id: newId(),
        groupId: l.group !== null ? (groupId.get(l.group) ?? null) : null,
        position: i + 1,
        title: l.label.slice(0, 160),
        mode: 'per_unit' as const,
        priceNo: l.priceNo ? l.priceNo.slice(0, 20) : null,
        unit: l.unit,
        qty: l.qty,
      })),
      remove: [...removeSectionIds],
    },
  };
}
