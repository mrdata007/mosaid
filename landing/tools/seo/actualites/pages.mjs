// « Actualités » (1459): the weekly product posts written by the n8n workflow 11 and stored by the API
// (POST /v1/public/site-posts). The two pages below are static shells: ../../../actualites.js fills them from
// GET https://api.mosaid.ma/v1/public/site-posts (text only, shown with textContent, never as HTML).
//   actualites/index.html          the list (in sitemap.xml)
//   actualites/article.html?slug=  one post (not in sitemap.xml: the address has no slug; the script sets canonical,
//                                  title and structured data of the post once loaded)
// French only. Change `updated` when the text of a page changes.
const updated = '2026-12-07';
const extraCss = ['actualites.css'];
const extraJs = ['actualites.js'];

export default [
  {
    file: 'actualites/index.html',
    lang: 'fr',
    updated,
    crumb: 'Actualités',
    noToc: true,
    extraCss,
    extraJs,
    title: 'Actualités Mosaid : nouveautés du logiciel de gestion | Mosaid',
    description: 'Les nouveautés de Mosaid, chaque semaine : TVA, marchés publics, stock, pointage, trésorerie et application mobile pour les PME au Maroc.',
    h1: 'Actualités Mosaid',
    lead: 'Chaque semaine, ce qui change dans Mosaid pour les PME marocaines : factures et TVA, marchés publics, stock, pointage, trésorerie et mobile.',
    card: ['Actualités', 'Les nouveautés de Mosaid, chaque semaine.'],
    sections: [
      {
        id: 'articles',
        h2: 'Les derniers articles',
        body: `<div id="posts" class="posts" data-state="loading" aria-live="polite">
        <p class="posts__msg">Chargement des articles…</p>
      </div>
      <noscript><p class="posts__msg">Les articles s’affichent avec JavaScript. Vous pouvez aussi <a href="articles/index.html">lire nos articles pratiques</a>.</p></noscript>`,
      },
    ],
  },
  {
    file: 'actualites/article.html',
    lang: 'fr',
    updated,
    parent: 'actualites/index.html',
    crumb: 'Article',
    noToc: true,
    noSitemap: true,
    extraCss,
    extraJs,
    title: 'Article | Actualités Mosaid',
    description: 'Une nouveauté de Mosaid expliquée simplement, avec la capture de l’écran concerné : factures, TVA, marchés publics, stock, pointage et trésorerie.',
    h1: 'Actualité Mosaid',
    lead: 'Une nouveauté de Mosaid, expliquée simplement.',
    card: ['Actualité', 'Une nouveauté de Mosaid.'],
    sections: [
      {
        id: 'article',
        h2: 'L’article',
        body: `<article id="post" class="post" data-state="loading" aria-live="polite">
        <p class="posts__msg">Chargement de l’article…</p>
      </article>
      <noscript><p class="posts__msg">L’article s’affiche avec JavaScript. <a href="actualites/index.html">Retour aux actualités</a>.</p></noscript>`,
      },
    ],
  },
];
