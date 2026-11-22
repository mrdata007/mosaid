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
function showSample([kind, cols, rows]) {
  const panel = el('section', undefined, 'sample ' + kind);
  if (kind === 'board') {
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
  const app = catalogue.find((a) => a.id === appId),
    entry = app?.entries.find((e) => e.id === id);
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
  if (entry && !entry.live) {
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
    const back = link((lang === 'ar' ? '› ' : '‹ ') + txt('Retour|رجوع'), entry ? '#' + app.id : '#');
    nav.append(back, link('Applications|التطبيقات', '#'));
    if (entry) nav.append(link(txt(app.title), '#' + app.id));
    main.append(nav);
  }
  const heading = title(entry?.title ?? app?.title ?? 'Applications|التطبيقات', 1);
  heading.tabIndex = -1;
  if (entry && !entry.live) {
    const head = el('div', undefined, 'module-heading');
    head.append(icon(app.id), heading);
    main.append(head);
  } else main.append(heading);
  document.title = heading.textContent + ' · Mosaid';
  if (entry) {
    const type = el(
      'p',
      entry.live
        ? 'Écran du logiciel · Données de démonstration|شاشة التطبيق · بيانات تجريبية'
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
      a.append(img);
      main.append(a);
    } else if (entry.live)
      main.append(link('Ouvrir dans Mosaid|فتح في مساعد', 'https://app.mosaid.ma/a/' + encodeURIComponent(app.id) + '/' + encodeURIComponent(entry.id)));
    else main.append(showSample(entry.sample));
  } else {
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
      if (!grid.childElementCount) grid.append(el('p', 'Aucun résultat|لا توجد نتائج'));
    }
    search.oninput = populate;
    populate();
  }
  if (focus) heading.focus();
}
window.addEventListener('hashchange', () => render(true));
render();
