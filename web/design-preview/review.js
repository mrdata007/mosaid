// The gallery uses illustrative records. Only explicit live ERP links leave the gallery.
const catalogue = JSON.parse(document.getElementById('catalogue').textContent);
let lang = 'fr';
let dark = matchMedia('(prefers-color-scheme: dark)').matches;
const txt = (value) => String(value).split('|')[lang === 'ar' && String(value).includes('|') ? 1 : 0];
function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = txt(text);
  if (cls) node.className = cls;
  return node;
}
function link(label, hash, cls) {
  const a = el('a', label, cls);
  a.href = hash;
  return a;
}
function icon(id) {
  const ns = 'http://www.w3.org/2000/svg',
    svg = document.createElementNS(ns, 'svg'),
    use = document.createElementNS(ns, 'use');
  svg.setAttribute('class', 'glyph');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('viewBox', '0 0 24 24');
  use.setAttribute('href', '#' + id);
  svg.append(use);
  return svg;
}
function title(value, level = 2) {
  return el('h' + level, value);
}
// Cross-app destinations for the catalogue products that each have a single screen.
const workGroups = [
  ['accueil', 'tableauxDeBord', 'applications', 'parametres'],
  ['inbox', 'discussion', 'whatsapp', 'contacts', 'crm', 'assistance', 'sondages'],
  ['calendrier', 'rendezVous', 'planning', 'todo', 'projet', 'feuillesDeTemps'],
  ['poste', 'fabrication', 'inventaire', 'qualite', 'codeBarres', 'iot', 'achats'],
  ['employes', 'recrutement', 'presences', 'conges', 'paie', 'pointage'],
  ['documents', 'connaissances', 'signature', 'verification', 'marches', 'chantiers'],
  ['ventes', 'pointDeVente', 'comptabilite', 'notesDeFrais'],
];
function relatedModules(app, entry) {
  const panel = el('section', undefined, 'module-links');
  const single = app.entries.length === 1;
  const siblings = single
    ? (workGroups.find((group) => group.includes(app.id)) ?? []).filter((id) => id !== app.id).map((id) => catalogue.find((a) => a.id === id))
    : app.entries.filter((e) => e !== entry);
  if (!siblings.length) return null;
  panel.append(title(single ? 'Applications associées|تطبيقات مرتبطة' : 'Autres modules|وحدات أخرى'));
  const grid = el('div', undefined, 'module-grid');
  for (const next of siblings.slice(0, 4)) {
    const item = link(undefined, single ? '#' + next.id : '#' + app.id + '/' + next.id);
    item.append(icon(single ? next.id : app.id), el('span', next.title));
    grid.append(item);
  }
  panel.append(grid);
  return panel;
}
function showSample([kind, cols, rows]) {
  const panel = el('section', undefined, 'sample ' + kind);
  if (kind === 'board') {
    panel.tabIndex = 0;
    panel.setAttribute('aria-label', txt('Tableau par étape|لوحة حسب المرحلة'));
    rows.forEach((r, i) => {
      const col = el('article');
      col.append(title(cols[i], 3), el('p', r[0]), el('small', r[1]));
      panel.append(col);
    });
  } else if (kind === 'bars') {
    panel.append(title(cols[1], 3));
    const max = Math.max(...rows.map((r) => Number(r[1])));
    for (const [name, value] of rows) {
      const row = el('div', undefined, 'metric');
      const p = el('progress');
      p.value = Number(value);
      p.max = max;
      p.setAttribute('aria-label', txt(name));
      row.append(el('span', name), el('strong', value), p);
      panel.append(row);
    }
  } else if (kind === 'messages') {
    for (const [name, message, time] of rows) {
      const row = el('article');
      row.append(el('strong', name), el('p', message), el('time', time));
      panel.append(row);
    }
  } else if (['reader', 'cards', 'agenda'].includes(kind)) {
    for (const [a, b, c] of rows) {
      const row = el('article');
      if (kind === 'agenda') row.append(el('time', a), title(b, 3), el('small', c));
      else row.append(title(a, 3), el('p', b));
      panel.append(row);
    }
  } else {
    const table = el('table'),
      head = table.createTHead().insertRow();
    for (const c of cols) {
      const th = el('th', c);
      th.scope = 'col';
      head.append(th);
    }
    const body = table.createTBody();
    for (const r of rows) {
      const row = body.insertRow();
      r.forEach((v, i) => {
        const cell = el(i ? 'td' : 'th', v);
        if (v.startsWith('Conforme|') || v.startsWith('À vérifier|')) {
          const state = el('span', v, v.startsWith('Conforme|') ? 'status good' : 'status pending');
          cell.replaceChildren(state);
        }
        if (!i) cell.scope = 'row';
        row.append(cell);
      });
    }
    panel.append(table);
    if (kind === 'receipt') {
      const total = rows.reduce((n, r) => n + Number.parseFloat(r.at(-1)), 0);
      panel.append(el('strong', txt('Total|المجموع') + ' · ' + total + ' DH', 'receipt-total'));
    }
  }
  return panel;
}
function button(label, fn) {
  const b = el('button', label);
  b.type = 'button';
  b.onclick = fn;
  return b;
}
function render(focus = false) {
  const [appId, id] = location.hash.slice(1).split('/');
  const app = catalogue.find((a) => a.id === appId);
  const entry = (!id && app?.entries.length === 1) ? app.entries[0] : app?.entries.find((e) => e.id === id);
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const root = document.getElementById('review');
  root.replaceChildren();
  const bar = el('header');
  const brand = link(undefined, '#', 'brand');
  brand.append(document.getElementById('brand-art').content.cloneNode(true));
  brand.setAttribute('aria-label', txt('Mosaid, applications|Mosaid، التطبيقات'));
  bar.append(
    brand,
    button(lang === 'fr' ? 'العربية' : 'Français', () => {
      lang = lang === 'fr' ? 'ar' : 'fr';
      render();
      document.querySelector('header button:first-of-type').focus();
    }),
    button(dark ? 'Mode clair|وضع فاتح' : 'Mode sombre|وضع داكن', () => {
      dark = !dark;
      render();
      document.querySelector('header button:last-of-type').focus();
    }),
  );
  root.append(bar);
  const layout = el('div', undefined, 'review-layout');
  root.append(layout);
  if (entry && !entry.image) {
    const rail = el('aside');
    rail.setAttribute('aria-label', txt('Applications|التطبيقات'));
    rail.append(link('Applications|التطبيقات', '#'));
    for (const a of catalogue) {
      const item = link(undefined, '#' + a.id);
      item.append(icon(a.id), el('span', a.title));
      if (a.id === app.id) item.setAttribute('aria-current', 'page');
      rail.append(item);
    }
    layout.append(rail);
  }
  const main = el('main');
  layout.append(main);
  if (app) {
    const nav = el('nav');
    const hasModules = app.entries.length > 1;
    const back = link((lang === 'ar' ? '› ' : '‹ ') + txt('Retour|رجوع'), entry && hasModules ? '#' + app.id : '#');
    nav.append(back, link('Applications|التطبيقات', '#'));
    if (entry && hasModules) nav.append(link(txt(app.title), '#' + app.id));
    main.append(nav);
  }
  const heading = title(entry?.title ?? app?.title ?? 'Applications|التطبيقات', 1);
  heading.tabIndex = -1;
  if (entry && !entry.image) {
    const head = el('div', undefined, 'module-heading');
    head.append(icon(app.id), heading);
    main.append(head);
  } else main.append(heading);
  document.title = heading.textContent + ' · Mosaid';
  if (entry) {
    const type = el(
      'p',
      entry.live
        ? entry.image ? 'Écran du logiciel · Données de démonstration|شاشة التطبيق · بيانات تجريبية' : 'Disponible dans votre espace Mosaid|متاح في فضاء مساعد الخاص بك'
        : 'Maquette · Données de démonstration|تصميم تجريبي · بيانات توضيحية',
      'sub',
    );
    main.append(type);
    if (entry.image) {
      const a = link(undefined, entry.image);
      const img = el('img');
      img.className = 'screen';
      img.alt = txt(entry.title) + ' · ' + txt('Capture en français|لقطة بالفرنسية');
      img.src = entry.image;
      if (entry.image.startsWith('data:')) a.download = app.id + '-' + entry.id + '.png';
      a.append(img);
      main.append(a);
    } else if (entry.live) {
      const url = new URL('https://app.mosaid.ma/a/' + encodeURIComponent(app.id) + '/' + encodeURIComponent(entry.id));
      url.searchParams.set('lang', lang);
      const links = el('div', undefined, 'live-actions');
      links.append(link('Ouvrir dans Mosaid|فتح في مساعد', url.href, 'review-action primary'));
      for (const view of entry.views ?? []) {
        url.searchParams.set('view', view.id);
        links.append(link(view.title, url.href, 'review-action'));
      }
      main.append(links);
    } else main.append(showSample(entry.sample));
    if (!entry.image) {
      const related = relatedModules(app, entry);
      if (related) main.append(related);
    }
  } else {
    if (!app && root.dataset.download) {
      const download = link('Télécharger la galerie|تنزيل المعرض', root.dataset.download, 'review-action');
      download.download = root.dataset.download;
      main.append(download);
    }
    const search = el('input');
    search.type = 'search';
    search.placeholder = txt('Rechercher|بحث');
    search.setAttribute('aria-label', search.placeholder);
    main.append(search);
    const grid = el('div', undefined, 'tiles');
    main.append(grid);
    const all = app ? app.entries : catalogue;
    function populate() {
      grid.replaceChildren();
      const q = search.value.trim().toLocaleLowerCase();
      for (const item of all.filter((x) => txt(x.title).toLocaleLowerCase().includes(q))) {
        const target = app ? app.id + '/' + item.id : item.id;
        const tile = link(undefined, '#' + target, 'tile');
        tile.append(icon(app?.id ?? item.id), el('strong', item.title));
        if (!app) tile.append(el('small', String(item.entries.length) + ' ' + txt('écran(s)|شاشة')));
        else tile.append(el('small', item.live ? 'Logiciel|التطبيق' : 'Maquette|تصميم'));
        grid.append(tile);
      }
      if (!grid.childElementCount) {
        const empty = el('div', undefined, 'search-empty');
        empty.append(el('p', 'Aucun résultat|لا توجد نتائج'), button('Effacer la recherche|مسح البحث', () => {
          search.value = '';
          populate();
          search.focus();
        }));
        grid.append(empty);
      }
    }
    search.oninput = populate;
    populate();
  }
  if (focus) heading.focus();
}
window.addEventListener('hashchange', () => render(true));
render();
