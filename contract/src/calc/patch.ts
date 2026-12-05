// Calculateur de devis: applies a calc.save patch (rows matched by id) to the stored quantity document, then evaluates
// it (engine.ts). Used by the API on save (official quantities, over the WHOLE document after the change) and by the
// web for the live preview, so both run the very same code.
import { evaluateDoc, type EngineLine, type LineResult } from './engine.js';
import type { CalcPatch } from '../ops/calc.js';

/** What app.calc_formula_doc answers: structure and quantities only, never money. */
export interface FormulaDoc {
  revision: number;
  frozen: boolean;
  variables: { key: string; value: string | null }[];
  sections: { id: string; groupId: string | null; position: number }[];
  groups: { id: string; position: number }[];
  lines: (EngineLine & { sectionId: string; position: number; libraryRowId: string | null })[];
}

export type FormulaDocLine = FormulaDoc['lines'][number];

/**
 * The document after the patch. `refValuesOf(rowId)` gives the reference values of a library row newly picked on a
 * line (read by the server, never taken from the client).
 */
export function applyPatch(doc: FormulaDoc, patch: CalcPatch, refValuesOf: (rowId: string) => Record<string, string>): FormulaDoc {
  const variables = doc.variables.map((v) => ({ ...v }));
  for (const p of patch.variables ?? []) {
    const v = variables.find((x) => x.key === p.key);
    if (v) v.value = p.value;
    else variables.push({ key: p.key, value: p.value });
  }
  const groups = doc.groups.filter((g) => !(patch.groups?.remove ?? []).includes(g.id));
  for (const g of patch.groups?.upsert ?? []) {
    const i = groups.findIndex((x) => x.id === g.id);
    const row = { id: g.id, position: g.position };
    if (i >= 0) groups[i] = row;
    else groups.push(row);
  }
  const removedSections = new Set(patch.sections?.remove ?? []);
  const sections = doc.sections.filter((s) => !removedSections.has(s.id));
  for (const s of patch.sections?.upsert ?? []) {
    const i = sections.findIndex((x) => x.id === s.id);
    const row = { id: s.id, groupId: s.groupId, position: s.position };
    if (i >= 0) sections[i] = row;
    else sections.push(row);
  }
  const removedLines = new Set(patch.lines?.remove ?? []);
  const lines = doc.lines.filter((l) => !removedLines.has(l.id) && !removedSections.has(l.sectionId));
  for (const l of patch.lines?.upsert ?? []) {
    const i = lines.findIndex((x) => x.id === l.id);
    const old = i >= 0 ? lines[i]! : null;
    const refValues = l.libraryRowId === null ? {} : old && old.libraryRowId === l.libraryRowId ? old.refValues : refValuesOf(l.libraryRowId);
    const row: FormulaDocLine = {
      id: l.id,
      sectionId: l.sectionId,
      position: l.position,
      label: l.label,
      kind: l.kind,
      qtyTyped: l.qtyTyped,
      qtyFormula: l.qtyFormula,
      inputs: l.inputs,
      refValues,
      wasteBp: l.wasteBp,
      step: l.step,
      publishes: l.publishes,
      publishesBasis: l.publishesBasis,
      libraryRowId: l.libraryRowId,
    };
    if (i >= 0) lines[i] = row;
    else lines.push(row);
  }
  const secPos = new Map(sections.map((s) => [s.id, s]));
  const grpPos = new Map(groups.map((g) => [g.id, g.position]));
  const order = (l: FormulaDocLine): [number, number, number] => {
    const s = secPos.get(l.sectionId);
    return [s?.groupId ? grpPos.get(s.groupId) ?? 0 : 0, s?.position ?? 0, l.position];
  };
  lines.sort((a, b) => {
    const x = order(a);
    const y = order(b);
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
  });
  return { revision: doc.revision, frozen: doc.frozen, variables, sections, groups, lines };
}

/** The quantities of every line, as the SQL writer takes them. */
export function quantitiesOf(doc: FormulaDoc): { id: string; qtyNet: string | null; qty: string | null; state: LineResult['state']; error: string | null; detail: string | null }[] {
  const res = evaluateDoc({ variables: doc.variables, lines: doc.lines });
  return doc.lines.map((l) => {
    const r = res.get(l.id)!;
    return { id: l.id, qtyNet: r.qtyNet, qty: r.qty, state: r.state, error: r.error, detail: r.detail };
  });
}
