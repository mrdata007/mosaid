import type { Pack } from './schema.js';

export interface CompanyExample {
  field_key: string;
  read_value: string;
  fixed_value: string;
}

export interface ReadPrompt {
  system: string;
  /** glossary + doc type + reading rules: same for every company, sent with cache_control */
  cacheable: string;
  /** this company's examples */
  perCall: string;
}

const SYSTEM =
  'You read a Moroccan business document (French, sometimes Arabic). ' +
  'Answer only with the declared field keys, as JSON. ' +
  'Write each value as printed on the document: do not convert, round or reformat. ' +
  'If a field is not on the document, set it to null. Never guess.';

const KIND_LABEL: Record<string, string> = {
  amount_centimes: 'montant',
  percent_bp: 'pourcentage',
  date: 'date',
  number: 'nombre',
  list: 'liste (séparée par ;)',
  text: 'texte',
};

export function buildReadPrompt(packs: Pack[], docType: string, companyExamples: CompanyExample[]): ReadPrompt {
  // commun always first, other packs keep the order given
  const ordered = [...packs.filter((p) => p.sector === 'commun'), ...packs.filter((p) => p.sector !== 'commun')];

  const dt = ordered.flatMap((p) => p.doc_types).find((d) => d.code === docType);
  if (!dt) throw new Error(`unknown doc type "${docType}"`);

  const parts: string[] = [];

  const glossary = ordered.flatMap((p) => p.glossary);
  if (glossary.length) {
    parts.push(
      '## Glossary\n' +
        glossary
          .map((g) => `- ${g.term}: ${g.meaning}${g.also.length ? ` (also: ${g.also.join(', ')})` : ''}`)
          .join('\n'),
    );
  }

  parts.push(
    `## Document type: ${dt.label_fr} (${dt.code})\nLooks like: ${dt.looks_like}\n\nFields:\n` +
      dt.fields.map((f) => `- ${f.key} (${KIND_LABEL[f.kind] ?? f.kind}${f.required ? ', usually present' : ''}): ${f.label_fr}`).join('\n'),
  );

  // Only reading rules, from every loaded pack. Trade/legal rules (default values, "à vérifier") stay out: next to
  // the fields they would invite the model to fill a value that is not on the paper. reads [] = every doc type.
  const rules = ordered
    .flatMap((p) => p.rules)
    .filter((r) => r.kind === 'lecture' && (r.reads.length === 0 || r.reads.includes(dt.code)));
  if (rules.length) parts.push('## Reading rules\n' + rules.map((r) => `- ${r.text_fr}`).join('\n'));

  const perCall = companyExamples.length
    ? '## Corrections made earlier by this company\n' +
      companyExamples.map((e) => `- ${e.field_key}: read "${e.read_value}", correct is "${e.fixed_value}"`).join('\n')
    : '';

  return { system: SYSTEM, cacheable: parts.join('\n\n'), perCall };
}
