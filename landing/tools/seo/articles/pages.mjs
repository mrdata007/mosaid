// Turns the article sources (fr/*.mjs, ar/*.mjs) into pages for tools/seo/build.mjs, with the two lists.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { lintArticle } from './lint.mjs';
import { GROUPS, TOPICS } from './topics.mjs';

const updated = '2026-11-27';
const fileOf = (slug, lang) => `articles/${lang === 'ar' ? 'ar-' : ''}${slug}.html`;
const indexOf = { fr: 'articles/index.html', ar: 'articles/ar.html' };

async function read(lang) {
  const dir = join(import.meta.dirname, lang);
  if (!existsSync(dir)) return [];
  const list = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.mjs')).sort()) list.push(...(await import(pathToFileURL(join(dir, f)).href)).default);
  return list;
}

const sources = { fr: await read('fr'), ar: await read('ar') };
const problems = [];
const used = new Map();
for (const lang of ['fr', 'ar']) {
  const seen = new Set();
  for (const a of sources[lang]) {
    problems.push(...lintArticle(a, lang));
    if (seen.has(a.slug)) problems.push(`${lang}/${a.slug}: written twice`);
    seen.add(a.slug);
    for (const k of a.keywords ?? []) {
      if (used.has(k.k)) problems.push(`${lang}/${a.slug}: keyword also in ${used.get(k.k)}: ${k.k}`);
      used.set(k.k, `${lang}/${a.slug}`);
    }
  }
}
if (problems.length) throw new Error(`articles:\n${problems.join('\n')}`);

const has = (lang, slug) => sources[lang].some((a) => a.slug === slug);

const pages = ['fr', 'ar'].flatMap((lang) =>
  sources[lang].map((a) => {
    const topic = TOPICS.find((t) => t[0] === a.slug);
    const solution = lang === 'fr' ? topic[2] : topic[3];
    const other = lang === 'fr' ? 'ar' : 'fr';
    return {
      ...a,
      file: fileOf(a.slug, lang), lang, updated: topic[5] ?? updated, article: true, group: topic[1], parent: indexOf[lang],
      alternates: has(other, a.slug) ? { [other]: fileOf(a.slug, other) } : undefined,
      related: [...a.related.filter((s) => has(lang, s)).map((s) => fileOf(s, lang)), solution],
    };
  }),
);

const LIST = {
  fr: {
    crumb: 'Articles', title: 'Articles : marchés publics, ERP, factures et chantier | Mosaid',
    description: 'Guides pratiques pour les PME marocaines : marchés publics, ERP, factures, TVA, paiements, stock, chantier, atelier et intelligence artificielle.',
    h1: 'Articles pratiques pour les PME marocaines', lead: 'Des explications claires sur les marchés publics, la gestion, la facturation et le terrain, avec leurs sources.',
    card: ['Articles', 'Guides pratiques pour les PME marocaines.'],
  },
  ar: {
    crumb: 'مقالات', title: 'مقالات: الصفقات العمومية والتسيير والفواتير | Mosaid',
    description: 'مقالات عملية للمقاولات المغربية: الصفقات العمومية، برامج التسيير، الفواتير والضريبة، الأداءات، المخزون، الأوراش والذكاء الاصطناعي.',
    h1: 'مقالات عملية للمقاولات المغربية', lead: 'شروح واضحة حول الصفقات العمومية والتسيير والفواتير والعمل الميداني، مع مصادرها.',
    card: ['مقالات', 'دلائل عملية للمقاولات المغربية.'],
  },
};

const lists = ['fr', 'ar'].filter((lang) => sources[lang].length).map((lang) => ({
  ...LIST[lang],
  file: indexOf[lang], lang, updated: pages.filter((p) => p.lang === lang).map((p) => p.modified ?? p.updated).sort().at(-1),
  alternates: sources[lang === 'fr' ? 'ar' : 'fr'].length ? { [lang === 'fr' ? 'ar' : 'fr']: indexOf[lang === 'fr' ? 'ar' : 'fr'] } : undefined,
  sections: Object.entries(GROUPS)
    .map(([id, name]) => [id, name[lang], pages.filter((p) => p.lang === lang && p.group === id)])
    .filter(([, , items]) => items.length)
    .map(([id, h2, items]) => ({ id, h2, body: `<ul class="related">${items.map((p) => `<li><a href="${p.file}"><strong>${p.card[0]}</strong><span>${p.card[1]}</span></a></li>`).join('')}</ul>` })),
}));

export default [...lists, ...pages];
