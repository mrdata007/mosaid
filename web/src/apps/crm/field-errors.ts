// CRM › a refused value said under its field (G10, 2026-11-30). A wrong e-mail on an opportunity showed only "Une
// erreur est survenue. Réessayez.": the input never left the browser (the client parses the op's zod first and
// answers invalid_input, with no field), and the server's own invalid_input has no field either. So on invalid_input
// the screen parses what it sent with the SAME op schema, finds the field path, and keeps "field -> refused value"
// here; the field's line (FieldDef.useHint) shows the sentence while the typed value is still the refused one.
import { useSyncExternalStore } from 'react';
import { ApiFailure } from '../../api/errors';
import { i18n } from '../../i18n';

type Issue = { path: readonly PropertyKey[] };
type Schema = { safeParse(v: unknown): { success: boolean; error?: { issues: readonly Issue[] } } };

/**
 * The fields an op's input refuses, by the op's own zod (the one the server parses): the path segment after
 * `under` (e.g. ['fields'] for opportunities.update), in the order of the issues, once each.
 */
export function refusedFields(schema: Schema, input: unknown, under: readonly string[] = []): string[] {
  const r = schema.safeParse(input);
  if (r.success || !r.error) return [];
  const out: string[] = [];
  for (const issue of r.error.issues) {
    const p = issue.path;
    if (!under.every((seg, i) => p[i] === seg)) continue;
    const f = p[under.length];
    if (typeof f === 'string' && !out.includes(f)) out.push(f);
  }
  return out;
}

/** A refusal tied to fields of a form (thrown by its save; the form's saveErrorText names them). */
export class FieldRefusal extends Error {
  constructor(readonly fields: readonly string[]) {
    super('invalid_input');
    this.name = 'FieldRefusal';
  }
}

/** The refused values of one form, by record ('new' for a new one) and field. */
export class RefusedValues {
  private values = new Map<string, string>();
  private listeners = new Set<() => void>();
  private version = 0;
  private readonly subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  private readonly snapshot = () => this.version;

  private emit() {
    this.version += 1;
    for (const l of this.listeners) l();
  }

  /** Replaces the refused values of a record. */
  set(record: string, refused: Readonly<Record<string, string>>): void {
    // deleting the visited key while iterating a Map is safe
    for (const k of this.values.keys()) if (k.startsWith(`${record}|`)) this.values.delete(k);
    for (const [f, v] of Object.entries(refused)) this.values.set(`${record}|${f}`, v.trim());
    this.emit();
  }

  clear(record: string): void {
    this.set(record, {});
  }

  /** True while the field still holds the value that was refused (pure read). */
  isRefused(record: string, field: string, value: string): boolean {
    return this.values.get(`${record}|${field}`) === value.trim();
  }

  /** Hook: as isRefused, re-rendered when a refusal is recorded or cleared. */
  useRefused(record: string, field: string, value: string): boolean {
    useSyncExternalStore(this.subscribe, this.snapshot);
    return this.isRefused(record, field, value);
  }
}

/** The sentence under a refused CRM field (crm:fieldErrors.<field>, else the general one). */
export function fieldErrorText(field: string): string {
  const key = `fieldErrors.${field}`;
  return i18n.exists(key, { ns: 'crm' }) ? i18n.t(key as 'fieldErrors.other', { ns: 'crm' }) : i18n.t('fieldErrors.other', { ns: 'crm' });
}

/** The form's top line for a refusal: the refused fields by their labels; null for anything else. */
export function fieldRefusalText(e: unknown, labelOf: (field: string) => string): string | null {
  if (!(e instanceof FieldRefusal)) return null;
  return i18n.t('fieldErrors.summary', { ns: 'crm', fields: e.fields.map(labelOf).join(', ') });
}

/** invalid_input from the client's parse or the server: the fields of `input` the schema refuses (maybe none). */
export function fieldsOfRefusal(e: unknown, schema: Schema, input: unknown, under: readonly string[] = []): string[] {
  if (!(e instanceof ApiFailure) || e.code !== 'invalid_input') return [];
  return refusedFields(schema, input, under);
}
