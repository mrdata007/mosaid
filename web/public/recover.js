// The page came but the app's own files did not (weak connection, a new version being put online): the screen would stay
// white. This small file, apart from the app, shows the loop and opens the page again once the server answers. Counts its
// reloads with src/lib/recovery.ts (same preference), so a fault that is not the connection never reloads for ever.
(function () {
  var KEY = 'mosaid.v1.recover.reloads';
  var MAX = 3;
  var FORGET = 600000;
  var waits = [3000, 5000, 10000, 20000, 30000];
  var step = 0;
  var box;

  // the app sets data-started first of all (src/main.tsx): from then on a white screen is only a slow one
  function empty() {
    return !('started' in document.documentElement.dataset);
  }

  function count() {
    try {
      var v = JSON.parse(localStorage.getItem(KEY));
      return v && Date.now() - v.at < FORGET ? v.n : 0;
    } catch (e) {
      return 0;
    }
  }

  function reload() {
    try {
      localStorage.setItem(KEY, JSON.stringify({ n: count() + 1, at: Date.now() }));
    } catch (e) {
      // storage off: no count is kept, so nothing reloads by itself (see show)
    }
    location.reload();
  }

  function canCount() {
    try {
      localStorage.setItem(KEY + '.test', '1');
      localStorage.removeItem(KEY + '.test');
      return true;
    } catch (e) {
      return false;
    }
  }

  function line(text, lang) {
    var p = document.createElement('p');
    p.lang = lang;
    p.dir = lang === 'ar' ? 'rtl' : 'ltr';
    p.textContent = text;
    box.appendChild(p);
  }

  function show() {
    var auto = canCount() && count() < MAX;
    var css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = '/recover.css';
    document.head.appendChild(css);
    box = document.createElement('div');
    box.className = 'recover';
    box.setAttribute('role', 'alert');
    var img = document.createElement('span');
    img.className = auto ? 'recover__loop' : 'recover__stop';
    box.appendChild(img);
    line(auto ? 'La page n’a pas pu se charger. Nouvel essai automatique…' : 'La page n’a pas pu se charger. Vérifiez votre connexion.', 'fr');
    line(auto ? 'تعذر تحميل الصفحة. نعيد المحاولة تلقائياً…' : 'تعذر تحميل الصفحة. تحقق من اتصالك بالإنترنت.', 'ar');
    var b = document.createElement('button');
    b.type = 'button';
    b.textContent = 'Réessayer · إعادة المحاولة';
    b.onclick = reload;
    box.appendChild(b);
    document.body.appendChild(box);
    if (auto) {
      window.addEventListener('online', probe);
      next();
    }
  }

  function next() {
    setTimeout(probe, waits[Math.min(step++, waits.length - 1)]);
  }

  var asking = false;
  function probe() {
    if (asking) return;
    if (!empty()) {
      box.remove(); // the app came after all, only late
      return;
    }
    asking = true;
    fetch('/healthz', { cache: 'no-store' })
      .then(
        function (r) { return r.status < 500; },
        function () { return false; },
      )
      .then(function (up) {
        asking = false;
        if (up) reload();
        else next();
      });
  }

  // "load" comes once every file has come or failed
  function start() {
    setTimeout(function () {
      if (empty()) show();
    }, 3000);
  }
  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start);
})();
