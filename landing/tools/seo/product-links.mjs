// SEO plan 2026-12-17, step 6: every guide and article links to the "logiciel" page that matches its topic, through the
// page's own "À lire aussi" cards (page.related), so the buying pages get links from the pages that already rank.
// The topic is the one of the sign-up block (signup.mjs); applied by build.mjs, checked by check.mjs and product-links.test.mjs.

import { SIGNUP_TOPICS, topicOf } from './signup.mjs';

// Topic -> product page per language. Same as the sign-up block's page, except the finance topic: its sign-up block points to
// Mosaid Finance, and its "logiciel" page is the cheques and LCN module.
export const PRODUCT = Object.fromEntries(Object.entries(SIGNUP_TOPICS).map(([topic, t]) => [topic, t.page]));
PRODUCT.finance = { fr: 'logiciel-cheques-lcn-maroc.html', ar: 'ar-cheques-lcn.html' };

// Pages whose sign-up topic is the generic "erp" but whose subject is a trade (the révision des prix pages are about works contracts).
const OVERRIDE = {
  'revision-prix-marches-publics-travaux': 'decomptes',
  'revision-prix-marches-btp-index-bat6': 'decomptes',
};

/** The product page a guide or article should link to, or null for any other page (lists included). */
export function productOf(page) {
  const m = /^(?:articles|guides)\/(?:ar-)?([a-z0-9-]+)\.html$/.exec(page.file);
  if (!m || m[1] === 'index' || m[1] === 'ar' || !page.article || !['fr', 'ar'].includes(page.lang)) return null;
  return PRODUCT[OVERRIDE[m[1]] ?? topicOf(m[1])][page.lang];
}

/** Adds the matching product page at the end of each guide's and article's related cards when it is missing. */
export function withProductLinks(pages) {
  const files = new Set(pages.map((p) => p.file));
  return pages.map((page) => {
    const product = productOf(page);
    if (!product || (page.related ?? []).includes(product)) return page;
    if (!files.has(product)) throw new Error(`product-links: ${page.file} -> unknown page ${product}`);
    return { ...page, related: [...(page.related ?? []), product] };
  });
}
