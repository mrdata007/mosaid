// demo.html: build a readable mailto instead of the browser's raw form encoding. Sends nothing itself.
(() => {
  const form = document.getElementById('demo-form');
  if (!form) return;
  const to = form.getAttribute('action').replace('mailto:', '');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!form.reportValidity()) return;
    const f = new FormData(form);
    const body = `Nom : ${f.get('nom')}\nSociété : ${f.get('societe')}\nTéléphone : ${f.get('tel') || '-'}\nMétier : ${f.get('metier')}\n\n${f.get('message') || ''}`;
    location.href = `mailto:${to}?subject=${encodeURIComponent('Demande de démo Mosaid - ' + f.get('societe'))}&body=${encodeURIComponent(body)}`;
  });
})();
