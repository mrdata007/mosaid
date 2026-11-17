/* Mosaid preview helpers. Preview only: the real app uses an icon component and real photos.
   - <i data-ico="search"></i>          -> our own line icon
   - <span data-face="3"></span>        -> placeholder face (stands in for a real photo)
   - <span data-pic="window"></span>    -> placeholder product / shop photo
   - ?rtl=1 in the URL                  -> flips the page to dir="rtl" to check mirroring
   - ?text=0                            -> owner screens in picture mode (text layer hidden)

   REAL PHOTOS: put the files in preview/photos/ and list them in PHOTOS below. Nothing else changes.
   Key = 'face-<n>' (the number in data-face) or 'pic-<name>' (the word in data-pic). */
(function () {
  var PHOTO_DIR = 'photos/';
  var PHOTOS = {
    // 'face-6': 'hassan.jpg',
    // 'face-1': 'khadija.jpg',
    // 'pic-window': 'fenetre-coulissante.jpg',
    // 'pic-office': 'residence-al-manar.jpg'
  };
  function photo(key) { return PHOTOS[key] ? '<img src="' + PHOTO_DIR + PHOTOS[key] + '" alt="" loading="lazy">' : ''; }
  var S = 'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"';
  var I = {
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M20 20l-4.6-4.6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    'chev-r': '<path d="M9 5l7 7-7 7"/>',
    'chev-l': '<path d="M15 5l-7 7 7 7"/>',
    'chev-d': '<path d="M5 9l7 7 7-7"/>',
    list: '<path d="M4 6h16M4 12h16M4 18h16"/>',
    kanban: '<rect x="4" y="4" width="6.5" height="16" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="10" rx="1.5"/>',
    calendar: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M8 3v4M16 3v4"/>',
    chart: '<path d="M5 20V11M12 20V4M19 20v-6"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    filter: '<path d="M4 5h16l-6 7.5V19l-4-2v-4.5z"/>',
    layers: '<path d="M12 4l8 4-8 4-8-4zM4 12l8 4 8-4M4 16l8 4 8-4"/>',
    star: '<path d="M12 4l2.5 5.2 5.7.8-4.1 4 1 5.7L12 17l-5.1 2.7 1-5.7-4.1-4 5.7-.8z"/>',
    chat: '<path d="M5 5h14a1 1 0 011 1v10a1 1 0 01-1 1h-8l-5 4v-4H5a1 1 0 01-1-1V6a1 1 0 011-1z"/>',
    clip: '<path d="M8.5 12.5l5.5-5.5a2.8 2.8 0 014 4l-7.5 7.5a4.6 4.6 0 01-6.5-6.5L11 5"/>',
    phone: '<path d="M6 4h3l1.5 4.5-2 1.5a12 12 0 005.5 5.5l1.5-2L20 15v3a2 2 0 01-2 2A14 14 0 014 6a2 2 0 012-2z"/>',
    mail: '<rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="M4 7l8 6 8-6"/>',
    eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
    more: '<circle cx="5.5" cy="12" r="1.2" fill="currentColor"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/><circle cx="18.5" cy="12" r="1.2" fill="currentColor"/>',
    sliders: '<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.5"/><circle cx="8" cy="17" r="2.5"/>',
    truck: '<path d="M3 7h11v9.5H3zM14 10h4l3 3v3.5h-7"/><circle cx="7.5" cy="17.5" r="1.8"/><circle cx="17.5" cy="17.5" r="1.8"/>',
    doc: '<path d="M7 3.5h7l4 4V20a.5.5 0 01-.5.5h-11A.5.5 0 016 20V4.5a1 1 0 011-1zM14 3.5V8h4M9.5 12.5h5M9.5 16h5"/>',
    cash: '<rect x="3" y="6.5" width="18" height="11" rx="1.5"/><circle cx="12" cy="12" r="2.6"/><path d="M6.5 9.5v.01M17.5 14.5v.01"/>',
    users: '<circle cx="9" cy="9" r="3.2"/><path d="M3 19c.6-3.4 3-5 6-5s5.4 1.6 6 5M16.5 13.6c2.5.2 4 1.8 4.5 4.4"/><circle cx="17" cy="8" r="2.5"/>',
    user: '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 20c.8-4 3.6-6 7-6s6.2 2 7 6"/>',
    box: '<path d="M12 3.5l8 4.2v8.6l-8 4.2-8-4.2V7.7zM4 7.7l8 4.3 8-4.3M12 12v8.5"/>',
    cart: '<path d="M3 4h2.5l2.2 10.5h10l2-7.5H7"/><circle cx="9.5" cy="18.5" r="1.4"/><circle cx="16.5" cy="18.5" r="1.4"/>',
    tool: '<path d="M14.5 5.5a4.5 4.5 0 00-5.6 5.6L4 16l4 4 4.9-4.9a4.5 4.5 0 005.6-5.6l-3 3-2.5-.5-.5-2.5z"/>',
    shield: '<path d="M12 3.5l7 2.5v5.5c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6zM9 12l2.2 2.2 4-4.2"/>',
    bank: '<path d="M4 9.5l8-5 8 5zM6.5 10v7M10.5 10v7M13.5 10v7M17.5 10v7M4 19.5h16"/>',
    gauge: '<path d="M4 17a8 8 0 1116 0M12 17l4-6"/>',
    receipt: '<path d="M6 3.5h12v17l-2-1.5-2 1.5-2-1.5-2 1.5-2-1.5-2 1.5zM9 8.5h6M9 12h6"/>',
    wallet: '<path d="M4 7.5A1.5 1.5 0 015.5 6H17v3M4 7.5V17a1.5 1.5 0 001.5 1.5h13A1.5 1.5 0 0020 17v-6.5A1.5 1.5 0 0018.5 9h-13A1.5 1.5 0 014 7.5zM16 13.5h.01"/>',
    badge: '<rect x="5" y="4" width="14" height="17" rx="2"/><circle cx="12" cy="11" r="2.5"/><path d="M8.5 17.5c.6-1.8 1.8-2.6 3.5-2.6s2.9.8 3.5 2.6M10 4V2.5h4V4"/>',
    checklist: '<path d="M4 6.5l1.8 1.8L9 5M12 7h8M4 12.5l1.8 1.8L9 11M12 13h8M4 18.5l1.8 1.8L9 17M12 19h8"/>',
    speaker: '<path d="M4 9.5v5h3.5l4.5 4V5.5l-4.5 4z" fill="currentColor"/><path d="M15.5 9a4.2 4.2 0 010 6M18 6.5a8 8 0 010 11"/>',
    'arrow-l': '<path d="M19 12H5M11 6l-6 6 6 6"/>',
    'arrow-r': '<path d="M5 12h14M13 6l6 6-6 6"/>',
    backspace: '<path d="M9 5.5h11v13H9L3.5 12zM12.5 9.5l4.5 5m0-5l-4.5 5"/>',
    lock: '<rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8 10.5V8a4 4 0 018 0v2.5"/>',
    camera: '<path d="M4 8h3.5l1.5-2.5h6L16.5 8H20v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
    home: '<path d="M4 11l8-7 8 7v9h-5.5v-5.5h-5V20H4z"/>',
    pencil: '<path d="M5 19l1-4L16.5 4.5l3 3L9 18z"/>',
    send: '<path d="M4 12l16-7-6 16-3-6.5z"/>',
    refresh: '<path d="M19 12a7 7 0 11-2.2-5.1M19 4.5v4h-4"/>',
    offline: '<path d="M7 18.5h10a4 4 0 001-7.9A6 6 0 006.6 9.2 4.6 4.6 0 007 18.5zM4 4l16 16"/>',
    inbox: '<path d="M4 13.5l2.5-8h11l2.5 8v5.5H4zM4 13.5h5a3 3 0 006 0h5"/>',
    printer: '<path d="M7 9V4h10v5M7 17H4.5V9h15v8H17M7 14h10v6H7z"/>',
    tag: '<path d="M4 4h7.5l8.5 8.5-7.5 7.5L4 11.5zM8.5 8.5h.01"/>'
  };
  var sprite = '<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>' +
    '<symbol id="m-mark" viewBox="0 0 100 71"><path fill="currentColor" d="M0,52 L0,30 A30,30 0 0 1 50,7.64 A30,30 0 0 1 100,30 L100,31 C100,65 92,69.4 69,71 C78,63.4 80,59 80,50 L80,30 A10,10 0 0 0 60,30 L60,52 A10,10 0 0 1 40,52 L40,30 A10,10 0 0 0 20,30 L20,52 A10,10 0 0 1 0,52 Z"/></symbol>';
  for (var k in I) sprite += '<symbol id="i-' + k + '" viewBox="0 0 24 24" ' + S + '>' + I[k] + '</symbol>';
  sprite += '</defs></svg>';
  document.body.insertAdjacentHTML('afterbegin', sprite);

  /* placeholder faces: [background, skin, hair/scarf colour, style, shirt] */
  var F = [
    ['#FFE1CF', '#B98058', '#1E1A1A', 'short', '#3B2BF5'],
    ['#DDEFE6', '#C99A74', '#0E7490', 'scarf', '#0E0E14'],
    ['#E5E3FF', '#8F5E3F', '#2A2320', 'beard', '#475569'],
    ['#FFEFC2', '#D3A27C', '#BE185D', 'scarf', '#7C3AED'],
    ['#DCECF8', '#A56F4A', '#EDEDF2', 'cap', '#0E7490'],
    ['#F3E1EC', '#C48D66', '#3A2A22', 'short', '#BE185D'],
    ['#E8E8EF', '#9A6646', '#77777F', 'beard', '#1D4ED8'],
    ['#E2F1F4', '#D9AE8B', '#5B3B2A', 'long', '#3B2BF5']
  ];
  function face(n) {
    var f = F[n % F.length], bg = f[0], skin = f[1], h = f[2], st = f[3], shirt = f[4], s = '';
    s += '<rect width="100" height="100" fill="' + bg + '"/>';
    if (st === 'long') s += '<path d="M28 44c0-18 10-27 22-27s22 9 22 27v30H28z" fill="' + h + '"/>';
    s += '<path d="M12 100c2-21 17-31 38-31s36 10 38 31z" fill="' + shirt + '"/><rect x="43" y="56" width="14" height="16" rx="5" fill="' + skin + '"/>';
    if (st === 'scarf') s += '<path d="M26 46c0-19 11-31 24-31s24 12 24 31c0 15-6 27-11 31H37c-5-4-11-16-11-31z" fill="' + h + '"/><ellipse cx="50" cy="46" rx="14" ry="16" fill="' + skin + '"/>';
    else s += '<circle cx="50" cy="44" r="19" fill="' + skin + '"/>';
    if (st === 'short' || st === 'beard') s += '<path d="M30 43c-2-17 9-26 20-26s22 9 20 26c-4-9-10-13-20-13s-16 4-20 13z" fill="' + h + '"/>';
    if (st === 'long') s += '<path d="M30 44c-1-15 9-23 20-23s21 8 20 23c-6-7-12-10-20-10s-14 3-20 10z" fill="' + h + '"/>';
    if (st === 'beard') s += '<path d="M32 48c1 14 8 20 18 20s17-6 18-20c-4 6-10 8-18 8s-14-2-18-8z" fill="' + h + '"/>';
    if (st === 'cap') s += '<path d="M31 37c1-12 9-19 19-19s18 7 19 19z" fill="' + h + '"/>';
    s += '<circle cx="43" cy="44" r="2.2" fill="#0E0E14"/><circle cx="57" cy="44" r="2.2" fill="#0E0E14"/><path d="M44 53c3 3 9 3 12 0" fill="none" stroke="#0E0E14" stroke-width="2" stroke-linecap="round"/>';
    return '<svg viewBox="0 0 100 100" role="img" aria-label="Photo">' + s + '</svg>';
  }
  /* placeholder product and shop photos */
  var P = {
    window: ['#DCEBFA', '<rect x="18" y="18" width="64" height="64" rx="3" fill="#fff" stroke="#475569" stroke-width="5"/><path d="M50 18v64M18 50h64" stroke="#475569" stroke-width="4"/><path d="M26 42l14-14M58 74l14-14" stroke="#9CC4EE" stroke-width="4" stroke-linecap="round"/>'],
    door: ['#F6E7D8', '<rect x="28" y="12" width="44" height="76" rx="3" fill="#A8683A"/><rect x="35" y="20" width="30" height="26" rx="2" fill="#8A522A"/><rect x="35" y="52" width="30" height="28" rx="2" fill="#8A522A"/><circle cx="64" cy="50" r="3" fill="#F2C94C"/>'],
    table: ['#EFE9FF', '<rect x="12" y="38" width="76" height="9" rx="3" fill="#8A522A"/><path d="M20 47v34M80 47v34M34 47v20M66 47v20" stroke="#5E3A1E" stroke-width="6" stroke-linecap="round"/>'],
    gate: ['#E4EEF0', '<path d="M14 86V34c0-12 72-12 72 0v52" fill="none" stroke="#2A2B3A" stroke-width="6"/><path d="M26 86V30M38 86V27M50 86V26M62 86V27M74 86V30M14 58h72" stroke="#2A2B3A" stroke-width="4"/>'],
    rail: ['#F0F0F5', '<path d="M10 34h80M10 78h80" stroke="#85879C" stroke-width="6" stroke-linecap="round"/><path d="M20 34v44M35 34v44M50 34v44M65 34v44M80 34v44" stroke="#85879C" stroke-width="4"/>'],
    cupboard: ['#FBEBDD', '<rect x="20" y="12" width="60" height="76" rx="3" fill="#C98D5A"/><path d="M50 12v76" stroke="#8A522A" stroke-width="3"/><circle cx="45" cy="50" r="2.5" fill="#5E3A1E"/><circle cx="55" cy="50" r="2.5" fill="#5E3A1E"/>'],
    shop1: ['#E5E3FF', '<rect x="16" y="40" width="68" height="46" fill="#fff"/><path d="M12 26h76l-4 18H16z" fill="#3B2BF5"/><path d="M27 26l-2 18M42 26l-1 18M58 26l1 18M73 26l2 18" stroke="#fff" stroke-width="3"/><rect x="24" y="54" width="22" height="20" fill="#DCEBFA"/><rect x="56" y="54" width="18" height="32" fill="#475569"/>'],
    shop2: ['#FBE4EE', '<rect x="16" y="40" width="68" height="46" fill="#fff"/><path d="M12 26h76l-4 18H16z" fill="#BE185D"/><path d="M27 26l-2 18M42 26l-1 18M58 26l1 18M73 26l2 18" stroke="#fff" stroke-width="3"/><rect x="24" y="54" width="22" height="20" fill="#DCEBFA"/><rect x="56" y="54" width="18" height="32" fill="#475569"/>'],
    shop3: ['#DDF0F4', '<rect x="16" y="40" width="68" height="46" fill="#fff"/><path d="M12 26h76l-4 18H16z" fill="#0E7490"/><path d="M27 26l-2 18M42 26l-1 18M58 26l1 18M73 26l2 18" stroke="#fff" stroke-width="3"/><rect x="24" y="54" width="22" height="20" fill="#DCEBFA"/><rect x="56" y="54" width="18" height="32" fill="#475569"/>'],
    office: ['#ECECF2', '<rect x="22" y="18" width="56" height="68" fill="#fff" stroke="#475569" stroke-width="4"/><path d="M34 32h8M58 32h8M34 46h8M58 46h8M34 60h8M58 60h8" stroke="#1D4ED8" stroke-width="6"/><rect x="44" y="70" width="12" height="16" fill="#475569"/>'],
    hall: ['#F0EAFE', '<path d="M12 40l38-22 38 22z" fill="#7C3AED"/><path d="M22 44v34M38 44v34M62 44v34M78 44v34" stroke="#475569" stroke-width="7"/><rect x="12" y="78" width="76" height="8" fill="#475569"/><rect x="45" y="56" width="10" height="22" fill="#2A2B3A"/>']
  };
  function pic(k) { var p = P[k] || P.window; return '<svg viewBox="0 0 100 100" role="img" aria-label="Photo"><rect width="100" height="100" fill="' + p[0] + '"/>' + p[1] + '</svg>'; }

  function hydrate(root) {
    root.querySelectorAll('[data-ico]').forEach(function (el) {
      el.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-' + el.getAttribute('data-ico') + '"/></svg>'; el.classList.add('mo-ico');
    });
    root.querySelectorAll('[data-face]').forEach(function (el) { el.innerHTML = photo('face-' + el.getAttribute('data-face')) || face(+el.getAttribute('data-face')); });
    root.querySelectorAll('[data-pic]').forEach(function (el) { el.innerHTML = photo('pic-' + el.getAttribute('data-pic')) || pic(el.getAttribute('data-pic')); });
    root.querySelectorAll('[data-mark]').forEach(function (el) { el.innerHTML = '<svg viewBox="0 0 100 71" aria-hidden="true"><use href="#m-mark"/></svg>'; });
  }
  hydrate(document);
  window.moHydrate = hydrate;

  var q = new URLSearchParams(location.search);
  if (q.get('rtl')) document.documentElement.setAttribute('dir', 'rtl');
  if (q.get('text') === '0') document.documentElement.setAttribute('data-text', 'off');
  document.querySelectorAll('[data-aa]').forEach(function (b) { b.setAttribute('aria-pressed', String(document.documentElement.getAttribute('data-text') !== 'off')); });

  /* small behaviours so the previews can be clicked */
  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-toggle]');
    if (t) { var el = document.querySelector(t.getAttribute('data-toggle')); if (el) { el.hidden = !el.hidden; t.setAttribute('aria-expanded', String(!el.hidden)); } return; }
    var tab = e.target.closest('[role="tab"]');
    if (tab) {
      tab.parentNode.querySelectorAll('[role="tab"]').forEach(function (x) { x.setAttribute('aria-selected', String(x === tab)); });
      var host = tab.closest('[data-tabs]'); if (!host) return;
      host.querySelectorAll('[role="tabpanel"]').forEach(function (p) { p.hidden = p.id !== tab.getAttribute('aria-controls'); });
      return;
    }
    var aa = e.target.closest('[data-aa]');
    if (aa) { var r = document.documentElement, on = r.getAttribute('data-text') !== 'off'; r.setAttribute('data-text', on ? 'off' : 'on'); aa.setAttribute('aria-pressed', String(!on)); return; }
    var sp = e.target.closest('.mo-speak');
    if (sp) { sp.classList.add('is-playing'); setTimeout(function () { sp.classList.remove('is-playing'); }, 1800); }
  });
})();
