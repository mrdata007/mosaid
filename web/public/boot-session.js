(function () {
  var h = location.hash || '';
  if (window.__mosaidBootClaimed || /[?#&]c=/.test('?' + h.replace(/^#/, '')) || /[?&]preview=1(?:&|$)/.test(location.search)) return;
  try {
    window.__mosaidBootFetch = fetch('/v1/web/session?welcome=1&app=1', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json', 'X-Mosaid-Web': '1' },
    });
  } catch {}
})();
