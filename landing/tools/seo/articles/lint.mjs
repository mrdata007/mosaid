// Rules for article source files. A writer runs it on their own files; the build runs it on all of them.
//   node landing/tools/seo/articles/lint.mjs articles/fr/<file>.mjs [...]   (paths from landing/tools/seo)
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { count, tokens } from '../match.mjs';
import { TOPICS } from './topics.mjs';

const seo = resolve(import.meta.dirname, '..');
const root = resolve(seo, '../..');
const plain = (html) => String(html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const slugs = new Set(TOPICS.map((t) => t[0]));

/** The keywords already given to another page (docs/seo/keywords.csv, lines outside articles/). */
function taken() {
  const file = resolve(root, '../docs/seo/keywords.csv');
  if (!existsSync(file)) return new Map();
  return new Map(readFileSync(file, 'utf8').replace(/^﻿/, '').trim().split(/\r?\n/).slice(1).map((l) => l.split(';')).filter((c) => !c[4].startsWith('articles/')).map((c) => [c[0], c[4]]));
}

export function lintArticle(a, lang, used = taken()) {
  const bad = [];
  const need = (ok, msg) => ok || bad.push(`${lang}/${a.slug}: ${msg}`);
  need(slugs.has(a.slug), 'slug is not in topics.mjs');
  for (const k of ['title', 'description', 'h1', 'lead', 'crumb']) need(typeof a[k] === 'string' && a[k].length > 0, `missing ${k}`);
  if (bad.length) return bad;
  need(a.title.length <= 65, `title ${a.title.length} characters (max 65)`);
  need(a.description.length >= 70 && a.description.length <= 165, `description ${a.description.length} characters (70-165)`);
  need(Array.isArray(a.card) && a.card.length === 2, 'card must be [title, summary]');
  need(Array.isArray(a.sections) && a.sections.length >= 4, 'at least 4 sections');
  need((a.sections ?? []).every((s) => /^[a-z0-9-]+$/.test(s.id) && s.h2 && s.body), 'every section needs id (a-z, 0-9, -), h2 and body');
  need(new Set((a.sections ?? []).map((s) => s.id)).size === (a.sections ?? []).length, 'section ids must be different');
  need(Array.isArray(a.faq) && a.faq.length >= 2, 'at least 2 questions in faq');
  need(Array.isArray(a.related) && a.related.length >= 2 && a.related.every((r) => slugs.has(r) && r !== a.slug), 'related: 2 or 3 other slugs');
  need(Array.isArray(a.sources), 'sources must be a list (empty only when the article states no legal, tax or accounting fact)');
  if (bad.length) return bad;
  const body = a.sections.map((s) => `${s.h2} ${s.body}`).join(' ');
  const everything = [a.title, a.description, a.h1, a.lead, plain(body), ...a.faq.flat().map(plain)].join(' . ');
  const words = plain(`${a.lead} ${body} ${a.faq.flat().join(' ')}`).split(' ').length;
  need(words >= (lang === 'ar' ? 500 : 650), `only ${words} words (min ${lang === 'ar' ? 500 : 650})`);
  need(words <= 1500, `${words} words (max 1500)`);
  need(!/<(h1|h2|script|style|img|iframe)\b/i.test(body), 'body may use h3, p, ul, ol, li, strong, em, a, table, thead, tbody, tr, th, td only');
  need(!/ style="| onclick=/i.test(body), 'no inline style or script attribute');
  for (const m of body.matchAll(/href="([^"]*)"/g)) {
    const ref = m[1].split('#')[0];
    need(!/^(https?:|\/)/.test(m[1]), `link must be a page of the site, written from its root: ${m[1]}`);
    if (ref && !/^(https?:|\/)/.test(ref)) {
      const article = /^articles\/(?:ar-)?([a-z0-9-]+)\.html$/.exec(ref);
      need(article ? slugs.has(article[1]) : existsSync(join(root, ref)), `link to a page that does not exist: ${ref}`);
    }
  }
  need(Array.isArray(a.keywords) && a.keywords.length >= 5 && a.keywords.length <= 12, '5 to 12 keywords');
  const hay = tokens(everything);
  for (const k of a.keywords ?? []) {
    need(typeof k.k === 'string' && ['informationnel', 'commercial', 'transactionnel'].includes(k.intent), 'keyword entries are { k, intent }');
    if (typeof k.k !== 'string') continue;
    const needle = tokens(k.k);
    need(count(hay, needle) > 0, `keyword not found in the article: ${k.k}`);
    need((count(hay, needle) * needle.length * 100) / hay.length <= 3.5, `keyword repeated too much (stuffing): ${k.k}`);
    need(!used.has(k.k), `keyword already belongs to ${used.get(k.k)}: ${k.k}`);
    need(!k.k.includes(';'), `no ";" in a keyword: ${k.k}`);
  }
  return bad;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const files = process.argv.slice(2);
  const used = taken();
  const problems = [];
  let n = 0;
  for (const file of files) {
    const path = resolve(seo, file);
    const lang = /[\\/]ar[\\/]/.test(path) ? 'ar' : 'fr';
    for (const a of (await import(pathToFileURL(path).href)).default) {
      n++;
      problems.push(...lintArticle(a, lang, used));
      for (const k of a.keywords ?? []) used.set(k.k, `${lang}/${a.slug}`);
    }
  }
  console.log(problems.length ? problems.join('\n') : `${n} article(s) pass`);
  process.exit(problems.length ? 1 : 0);
}
