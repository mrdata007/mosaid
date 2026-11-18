import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { parseExpr } from './expr.js';
import { packSchema, type Pack, type SectorCode } from './schema.js';

export interface PackErrorInfo {
  file: string;
  entry: string;
  problem: string;
}

export class PackError extends Error implements PackErrorInfo {
  constructor(
    public file: string,
    public entry: string,
    public problem: string,
  ) {
    super(`${file}: ${entry}: ${problem}`);
    this.name = 'PackError';
  }
}

const EXPR_CHARS = /^[a-z0-9_ +\-*/=.()]+$/;

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim();

export function loadPack(dir: string): Pack {
  const file = join(dir, 'pack.yaml');
  let raw: unknown;
  try {
    raw = parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new PackError(file, '(file)', `cannot read or parse YAML: ${(e as Error).message}`);
  }

  const parsed = packSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const path = issue.path.join('.') || '(root)';
    const last = String(issue.path[issue.path.length - 1] ?? '');
    const problem =
      issue.code === 'unrecognized_keys'
        ? `unknown key ${issue.keys.map((k) => `"${k}"`).join(', ')} (a comma or colon in unquoted text? put the text in quotes)`
        : issue.code === 'invalid_type' && issue.message.toLowerCase().includes('undefined')
        ? `missing field ${last}`
        : `${issue.message} (${last})`;
    throw new PackError(file, path, problem);
  }
  const pack = parsed.data;

  // glossary: unique terms and aliases, accent- and case-insensitive
  const seenTerms = new Map<string, string>();
  for (const g of pack.glossary) {
    for (const t of [g.term, ...g.also]) {
      const k = fold(t);
      const prev = seenTerms.get(k);
      if (prev !== undefined) {
        throw new PackError(file, `glossary.${g.term}`, `term "${t}" already listed (as "${prev}")`);
      }
      seenTerms.set(k, t);
    }
  }

  const seenDocs = new Set<string>();
  for (const d of pack.doc_types) {
    if (seenDocs.has(d.code)) throw new PackError(file, `doc_types.${d.code}`, 'duplicate doc type code');
    seenDocs.add(d.code);

    const keys = new Set<string>();
    for (const f of d.fields) {
      if (keys.has(f.key)) {
        throw new PackError(file, `doc_types.${d.code}.fields.${f.key}`, 'duplicate field key');
      }
      keys.add(f.key);
    }

    for (const c of d.checks) {
      const entry = `doc_types.${d.code}.checks.${c.id}`;
      if (!EXPR_CHARS.test(c.expr)) {
        throw new PackError(file, entry, `expr contains characters not allowed: "${c.expr}"`);
      }
      for (const id of c.expr.match(/[a-z_][a-z0-9_]*/g) ?? []) {
        if (!keys.has(id)) throw new PackError(file, entry, `expr names unknown field ${id}`);
      }
      try {
        parseExpr(c.expr);
      } catch (e) {
        throw new PackError(file, entry, `expr does not parse: ${(e as Error).message} ("${c.expr}")`);
      }
    }
  }

  const seenRules = new Set<string>();
  for (const r of pack.rules) {
    if (seenRules.has(r.id)) throw new PackError(file, `rules.${r.id}`, 'duplicate rule id');
    seenRules.add(r.id);
    if (r.kind === 'lecture' && fold(r.source) === 'a verifier') {
      throw new PackError(file, `rules.${r.id}`, 'a reading rule (kind: lecture) cannot be "à vérifier": it would reach the read prompt; use kind: metier');
    }
  }

  return pack;
}

/** Loads commun first, then the given sectors. A doc type code found in two packs is refused (no silent winner). */
export function loadPacksFor(root: string, sectors: SectorCode[]): Pack[] {
  const ordered = ['commun', ...sectors.filter((s) => s !== 'commun')] as SectorCode[];
  const packs = [...new Set(ordered)].map((s) => loadPack(join(root, s)));
  const owner = new Map<string, string>();
  for (const p of packs) {
    for (const d of p.doc_types) {
      const prev = owner.get(d.code);
      if (prev !== undefined) {
        throw new PackError(join(root, p.sector, 'pack.yaml'), `doc_types.${d.code}`, `doc type code "${d.code}" is in both pack ${prev} and pack ${p.sector}`);
      }
      owner.set(d.code, p.sector);
    }
  }
  return packs;
}

/** The knowledge version of a reading: every pack in load order, e.g. "commun@1.2.0+btp@1.1.0". Stored as pack_version. */
export function packVersionString(packs: Pack[]): string {
  return packs.map((p) => `${p.sector}@${p.version}`).join('+');
}
