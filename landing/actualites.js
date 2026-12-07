// « Actualités » of mosaid.ma (list: actualites/index.html, one post: actualites/article.html?slug=...).
// Reads GET https://api.mosaid.ma/v1/public/site-posts (public, no cookie, cached 5 minutes) and shows the posts with
// textContent only: the text is never treated as HTML. No tracking, no other host. Strict CSP compatible.
(function () {
  'use strict';

  var API = 'https://api.mosaid.ma';
  var SITE = 'https://mosaid.ma';
  // Local test only: ?api=http://127.0.0.1:PORT on a loopback page (same rule as form.js).
  var local = /^(127\.0\.0\.1|localhost)$/.test(location.hostname);
  var override = local ? new URLSearchParams(location.search).get('api') : null;
  if (override && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(override)) API = override;

  // Pictures of the app (img/shots): one per feature when it exists, else the home picture. Paths are relative to /actualites/.
  var SHOTS = {
    tva: ['../img/shots/feat-tva-fr.webp', 720, 540],
    marches: ['../img/shots/feat-marches-fr.webp', 720, 540],
    stock: ['../img/shots/feat-stock-fr.webp', 720, 540],
    pointage: ['../img/shots/feat-pointage-fr.webp', 585, 438],
    mobile: ['../img/shots/hero-phone-fr.webp', 585, 960],
  };
  var HERO = ['../img/shots/hero-fr.webp', 1600, 1000];
  var shotOf = function (feature) { return SHOTS[feature] || HERO; };
  var LABELS = { tva: 'Facturation et TVA', marches: 'Marchés publics', stock: 'Stock et achats', pointage: 'Pointage', tresorerie: 'Trésorerie', mobile: 'Application mobile' };

  var fmt = new Intl.DateTimeFormat('fr-MA', { dateStyle: 'long', timeZone: 'Africa/Casablanca', numberingSystem: 'latn' });
  var dateOf = function (iso) { return fmt.format(new Date(iso)); };

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function picture(feature, cls) {
    var s = shotOf(feature);
    var img = el('img', cls);
    img.src = s[0];
    img.width = s[1];
    img.height = s[2];
    img.alt = 'Capture d’écran de Mosaid' + (LABELS[feature] ? ' : ' + LABELS[feature].toLowerCase() : '') + ' (données fictives)';
    img.loading = 'lazy';
    img.decoding = 'async';
    return img;
  }

  function load(limit) {
    return fetch(API + '/v1/public/site-posts?limit=' + limit, { headers: { accept: 'application/json' }, credentials: 'omit' }).then(function (r) {
      if (!r.ok) throw new Error('http_' + r.status);
      return r.json();
    }).then(function (j) {
      if (!j || !Array.isArray(j.posts)) throw new Error('bad_answer');
      return j.posts;
    });
  }

  function message(box, text, retry) {
    box.replaceChildren();
    box.dataset.state = retry ? 'error' : 'empty';
    var p = el('p', 'posts__msg', text);
    box.appendChild(p);
    if (retry) {
      var b = el('button', 'btn btn--ghost', 'Réessayer');
      b.type = 'button';
      b.addEventListener('click', retry);
      box.appendChild(b);
    }
  }

  function excerpt(text) {
    var flat = text.replace(/\s+/g, ' ').trim();
    return flat.length > 170 ? flat.slice(0, 170).replace(/\s+\S*$/, '') + '…' : flat;
  }

  // ---------------------------------------------------------------- list
  var list = document.getElementById('posts');
  if (list) {
    var showList = function () {
      list.dataset.state = 'loading';
      list.replaceChildren(el('p', 'posts__msg', 'Chargement des articles…'));
      load(20).then(function (posts) {
        if (!posts.length) return message(list, 'Bientôt nos premiers articles');
        list.replaceChildren();
        list.dataset.state = 'ready';
        var ul = el('ul', 'posts__list');
        posts.forEach(function (p) {
          var li = el('li', 'posts__item');
          var a = el('a', 'posts__card');
          a.href = 'article.html?slug=' + encodeURIComponent(p.slug);
          a.appendChild(picture(p.feature, 'posts__img'));
          var body = el('div', 'posts__body');
          if (LABELS[p.feature]) body.appendChild(el('span', 'posts__tag', LABELS[p.feature]));
          body.appendChild(el('strong', 'posts__title', p.title));
          var t = el('time', 'posts__date', dateOf(p.published_at));
          t.dateTime = p.published_at;
          body.appendChild(t);
          body.appendChild(el('span', 'posts__excerpt', excerpt(p.text)));
          a.appendChild(body);
          li.appendChild(a);
          ul.appendChild(li);
        });
        list.appendChild(ul);
      }).catch(function () {
        message(list, 'Les articles ne se chargent pas pour le moment.', showList);
      });
    };
    showList();
  }

  // ---------------------------------------------------------------- one post
  var box = document.getElementById('post');
  if (box) {
    var slug = new URLSearchParams(location.search).get('slug') || '';

    var setMeta = function (sel, attr, value) {
      var n = document.querySelector(sel);
      if (n) n.setAttribute(attr, value);
    };

    var notFound = function () {
      // not an article any more (or a wrong address): keep it out of the search results
      var m = document.createElement('meta');
      m.name = 'robots';
      m.content = 'noindex';
      document.head.appendChild(m);
      var h1 = document.querySelector('main h1');
      if (h1) h1.textContent = 'Article introuvable';
      var h2 = document.getElementById('h-article');
      if (h2) h2.remove();
      box.replaceChildren();
      box.dataset.state = 'empty';
      box.appendChild(el('p', 'posts__msg', 'Cet article n’existe pas ou n’est plus publié.'));
      var a = el('a', 'btn btn--ghost', 'Voir toutes les actualités');
      a.href = 'index.html';
      box.appendChild(a);
    };

    // The text is plain: blank line = new paragraph, lines starting with « • » = a bullet list.
    var renderText = function (text) {
      var wrap = el('div', 'post__text');
      text.split(/\n{2,}/).forEach(function (block) {
        var lines = block.split('\n').filter(function (l) { return l.trim() !== ''; });
        var i = 0;
        while (i < lines.length) {
          if (/^\s*[•\-*]\s+/.test(lines[i])) {
            var ul = el('ul');
            while (i < lines.length && /^\s*[•\-*]\s+/.test(lines[i])) {
              ul.appendChild(el('li', '', lines[i].replace(/^\s*[•\-*]\s+/, '')));
              i++;
            }
            wrap.appendChild(ul);
          } else {
            var para = [];
            while (i < lines.length && !/^\s*[•\-*]\s+/.test(lines[i])) para.push(lines[i++]);
            wrap.appendChild(el('p', '', para.join(' ')));
          }
        }
      });
      return wrap;
    };

    var show = function (p) {
      var url = SITE + '/actualites/article.html?slug=' + encodeURIComponent(p.slug);
      var title = p.title + ' | Mosaid';
      var desc = excerpt(p.text);
      var image = SITE + shotOf(p.feature)[0].replace('..', '');
      document.title = title;
      setMeta('meta[name="description"]', 'content', desc);
      setMeta('link[rel="canonical"]', 'href', url);
      setMeta('link[rel="alternate"][hreflang]', 'href', url);
      setMeta('meta[property="og:title"]', 'content', title);
      setMeta('meta[property="og:description"]', 'content', desc);
      setMeta('meta[property="og:url"]', 'content', url);
      setMeta('meta[property="og:type"]', 'content', 'article');
      setMeta('meta[property="og:image"]', 'content', image);
      setMeta('meta[name="twitter:title"]', 'content', title);
      setMeta('meta[name="twitter:description"]', 'content', desc);
      setMeta('meta[name="twitter:image"]', 'content', image);
      var ld = document.createElement('script');
      ld.type = 'application/ld+json';
      ld.textContent = JSON.stringify({
        '@context': 'https://schema.org', '@type': 'BlogPosting', headline: p.title, description: desc, inLanguage: 'fr',
        datePublished: p.published_at, dateModified: p.published_at, mainEntityOfPage: url, image: image,
        author: { '@type': 'Organization', name: 'Mosaid', url: SITE + '/' }, publisher: { '@type': 'Organization', name: 'Mosaid', url: SITE + '/' },
      });
      document.head.appendChild(ld);

      var h1 = document.querySelector('main h1');
      if (h1) h1.textContent = p.title;
      var lead = document.querySelector('main .doc__lead');
      if (lead) lead.textContent = LABELS[p.feature] ? LABELS[p.feature] + ' · Actualités Mosaid' : 'Actualités Mosaid';
      var crumb = document.querySelector('.crumbs [aria-current="page"]');
      if (crumb) crumb.textContent = p.title.length > 40 ? p.title.slice(0, 40).replace(/\s+\S*$/, '') + '…' : p.title;
      var h2 = document.getElementById('h-article');
      if (h2) h2.remove();

      box.replaceChildren();
      box.dataset.state = 'ready';
      var t = el('p', 'post__date');
      var time = el('time', '', 'Publié le ' + dateOf(p.published_at) + ' par l’équipe Mosaid');
      time.dateTime = p.published_at;
      t.appendChild(time);
      box.appendChild(t);
      var fig = el('figure', 'post__fig');
      fig.appendChild(picture(p.feature, 'post__img'));
      box.appendChild(fig);
      box.appendChild(renderText(p.text));
      if (p.source_names) box.appendChild(el('p', 'post__sources', 'Sources : ' + p.source_names));
      var back = el('p', 'post__back');
      var a = el('a', '', '← Toutes les actualités');
      a.href = 'index.html';
      back.appendChild(a);
      box.appendChild(back);
    };

    var run = function () {
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) return notFound();
      load(100).then(function (posts) {
        var p = posts.filter(function (x) { return x.slug === slug; })[0];
        if (p) show(p); else notFound();
      }).catch(function () {
        message(box, 'L’article ne se charge pas pour le moment.', run);
      });
    };
    run();
  }
})();
