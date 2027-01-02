import { describe, expect, it } from 'vitest';
import { appSentences, foldNotes, noteKind, toggleNote } from './fold-notes';

const known = appSentences({
  help: 'Les produits apparaissent ici après la première réception.',
  two: 'Une paie par mois. Saisissez le temps, puis calculez.',
  count: 'Nombre de jours avant suppression : {{count}} jours au plus.',
  final: 'Une fois confirmée, elle ne peut plus être modifiée.',
  ask: 'Annuler la commande de ce client maintenant ?',
  none: 'Aucun devis pour le moment ici.',
  warn: 'Le taux n’est pas encore validé.',
  number: 'Le devis devient officiel. Vous ne pourrez plus le modifier.',
  lost: 'Si vous quittez, le client et les lignes tapées seront perdus.',
  reception: 'La réception définitive libère la caution du marché.',
  nothingLost: 'Pas de connexion : rien n’est perdu, réessayez.',
  amount: 'Écrivez un montant, par exemple 1500 ou 1500,50.',
  blocked: 'Réglez d’abord les points bloquants de cette paie.',
  off: 'La prévision est désactivée pour cette entreprise.',
  below: 'Commune du siège : à choisir ci-dessous dans la liste.',
  days: 'Nombre de jours avant qu’un document soit supprimé définitivement.',
  arHelp: 'تظهر المنتجات هنا بعد أول استلام.',
  arFinal: 'بعد التأكيد، لا يمكن تعديلها أو حذفها.',
  arNone: 'لا توجد أي وثيقة هنا حالياً.',
  arAsk: 'هل تريد إلغاء طلبية هذا الزبون الآن؟',
  arReception: 'التسلّم النهائي يحرر كفالة هذه الصفقة.',
});

function screen(html: string): HTMLElement {
  document.body.innerHTML = `<div class="o-webclient">${html}</div>`;
  foldNotes(document.body, known);
  return document.body;
}
const marked = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>('[data-fold]')].map((e) => [e.id, e.dataset.fold]);

describe('folded messages', () => {
  it('folds the app’s own explanations, never what a person typed', () => {
    const root = screen(`<p id="a">Les produits apparaissent ici après la première réception.</p>
      <p id="b">Le client veut sa livraison lundi matin sans faute.</p>
      <div><p id="c">Une paie par mois. Saisissez le temps, puis calculez.</p></div>
      <p id="d">Nombre de jours avant suppression : 30 jours au plus.</p>
      <div class="o-wholesale-warning"><p id="e">Le client veut sa livraison lundi matin sans faute.</p></div>`);
    expect(marked(root)).toEqual([['a', 'info'], ['c', 'info'], ['d', 'info']]);
    const a = root.querySelector('#a')!;
    expect(a.getAttribute('aria-expanded')).toBe('false');
    expect(a.getAttribute('aria-label')).toBe('Explication');
    expect(a.textContent).toContain('première réception'); // the words stay on the page
  });

  it('leaves how things stand written out: switched off, a pointer to what to do, a page with no access', () => {
    const root = screen(`<p>La prévision est désactivée pour cette entreprise.</p><div><p>Commune du siège : à choisir ci-dessous dans la liste.</p></div>
      <div data-no-access><p>Les produits apparaissent ici après la première réception.</p></div>
      <div><p id="d">Nombre de jours avant qu’un document soit supprimé définitivement.</p></div>`);
    expect(marked(root)).toEqual([['d', 'info']]); // a setting that counts days is an explanation, nothing is about to be deleted
  });

  it('names warnings, errors and permanent actions by what they are', () => {
    const root = screen(`<div class="o-mp-warn" id="w">Le taux n’est pas encore validé.</div>
      <p role="alert" id="e">Le serveur ne répond pas.</p>
      <div class="o-dialog__body"><p id="f">Une fois confirmée, elle ne peut plus être modifiée.</p></div>`);
    expect(marked(root)).toEqual([['w', 'warn'], ['e', 'error'], ['f', 'final']]);
    expect(root.querySelector('#e')!.getAttribute('role')).toBe('alert');
  });

  it('says « Irréversible » only when the person cannot go back', () => {
    const root = screen(`<div><p id="a">Le devis devient officiel. Vous ne pourrez plus le modifier.</p></div>
      <div><p id="b">Si vous quittez, le client et les lignes tapées seront perdus.</p></div>
      <div><p id="c">La réception définitive libère la caution du marché.</p></div>
      <div><p id="d">Pas de connexion : rien n’est perdu, réessayez.</p></div>`);
    expect(marked(root)).toEqual([['a', 'final'], ['b', 'final'], ['c', 'info']]); // « Pas de connexion » is how things stand
  });

  it('works in Arabic', () => {
    document.body.innerHTML = `<div class="o-webclient"><div><p id="a">تظهر المنتجات هنا بعد أول استلام.</p></div>
      <div><p id="b">بعد التأكيد، لا يمكن تعديلها أو حذفها.</p></div><p id="c">لا توجد أي وثيقة هنا حالياً.</p>
      <p id="d">هل تريد إلغاء طلبية هذا الزبون الآن؟</p><div><p id="e">التسلّم النهائي يحرر كفالة هذه الصفقة.</p></div></div>`;
    foldNotes(document.body, known, true);
    expect(marked(document.body)).toEqual([['a', 'info'], ['b', 'final'], ['e', 'info']]);
    expect(document.querySelector('#b')!.getAttribute('aria-label')).toBe('لا رجعة فيه');
  });

  it('says « Erreur » for the text of a field that is marked wrong, and keeps it as the field’s description', () => {
    const root = screen(`<input aria-invalid="true" aria-describedby="h"><span id="h">Écrivez un montant, par exemple 1500 ou 1500,50.</span>`);
    expect(marked(root)).toEqual([['h', 'error']]);
    expect(root.querySelector('#h')!.hasAttribute('aria-label')).toBe(false); // the field still reads the words, not « Erreur »
    root.querySelector('input')!.removeAttribute('aria-invalid');
    foldNotes(document.body, known);
    expect(marked(root)).toEqual([['h', 'info']]);
  });

  it('says « Attention » for why something cannot be saved yet', () => {
    const root = screen(`<div><button disabled aria-describedby="c">Vérifier</button><p id="c">Réglez d’abord les points bloquants de cette paie.</p></div>`);
    expect(marked(root)).toEqual([['c', 'warn']]);
    root.querySelector('button')!.disabled = false;
    foldNotes(document.body, known);
    expect(marked(root)).toEqual([['c', 'info']]);
  });

  it('leaves questions, empty pages, buttons, headings, agreements, the account strip and sign-in written out', () => {
    const text = 'Les produits apparaissent ici après la première réception.';
    const root = screen(`<p>Annuler la commande de ce client maintenant ?</p><p>Aucun devis pour le moment ici.</p>
      <button><span>${text}</span></button><label><span>${text}</span></label><h2><span>${text}</span></h2>
      <p class="o-state__title">${text}</p><div class="mo-consent"><p>${text}</p></div>
      <div class="o-plan-strip"><span>${text}</span></div><p data-written>${text}</p><span class="o-info"><span>${text}</span></span>`);
    expect(marked(root)).toEqual([]);
    document.body.innerHTML = `<div class="mo-auth"><p role="alert">Le mot de passe est faux.</p></div>`;
    expect(noteKind(document.querySelector('p')!, known)).toBeNull();
  });

  it('keeps a message’s button in reach: only the words fold', () => {
    const root = screen(`<div role="alert" id="box"><p id="words">La lecture a échoué ici.</p><button>Réessayer</button></div>`);
    expect(marked(root)).toEqual([['words', 'error']]);
  });

  it('opens and closes on a press, two explanations in a row sharing one mark', () => {
    const root = screen(`<p id="a">Les produits apparaissent ici après la première réception.</p>
      <p id="b">Une paie par mois. Saisissez le temps, puis calculez.</p>`);
    const a = root.querySelector<HTMLElement>('#a')!;
    const b = root.querySelector<HTMLElement>('#b')!;
    expect(b.hasAttribute('data-fold-more')).toBe(true);
    toggleNote(a);
    expect([a.dataset.foldOpen, b.dataset.foldOpen]).toEqual(['true', 'true']);
    expect(a.hasAttribute('aria-label')).toBe(false);
    foldNotes(document.body, known); // a redraw keeps it open
    expect(a.dataset.foldOpen).toBe('true');
    toggleNote(a);
    expect([a.dataset.foldOpen, b.dataset.foldOpen]).toEqual(['false', 'false']);
  });

  it('takes the mark off when the message is no longer one', () => {
    const root = screen(`<p id="a">Les produits apparaissent ici après la première réception.</p>`);
    const a = root.querySelector('#a')!;
    a.textContent = '12 produits';
    foldNotes(document.body, known);
    expect(a.hasAttribute('data-fold')).toBe(false);
    expect(a.hasAttribute('role')).toBe(false);
  });
});

describe('folded lists', () => {
  it('folds a list of things to fix under the message that announces it', () => {
    const root = screen(`<p role="alert" id="e">Le fichier ne peut pas être produit :</p>
      <ul class="o-pa-cnss-refusals" id="l"><li><span>Réglez d’abord les points bloquants de cette paie.</span></li><li>Autre point.</li></ul>`);
    expect(marked(root)).toEqual([['e', 'error'], ['l', 'error']]);
    const e = root.querySelector<HTMLElement>('#e')!;
    const l = root.querySelector<HTMLElement>('#l')!;
    expect(l.hasAttribute('data-fold-more')).toBe(true);
    toggleNote(e);
    expect(l.dataset.foldOpen).toBe('true');
  });

  it('folds numbered steps as one, and leaves a list of records alone', () => {
    const root = screen(`<ol id="steps"><li>Les produits apparaissent ici après la première réception.</li><li>Importez le fichier.</li></ol>
      <ul><li>Article premier</li><li>Article second</li></ul><ul class="o-pa-warnings"><li>Salma Démo</li></ul>`);
    expect(marked(root)).toEqual([['steps', 'info']]);
  });
});

describe('what the app hides', () => {
  it('stays hidden: no mark for it', () => {
    const root = screen('<p role="alert" id="a" style="display: none">Le stock est insuffisant ici.</p><p role="alert" id="b">Le stock est insuffisant ici.</p>');
    expect(marked(root)).toEqual([['b', 'error']]);
    foldNotes(document.body, known);
    expect(marked(root)).toEqual([['b', 'error']]); // and again once it carries its mark
  });
});

// The wording lists are checked against the real translations, so a new sentence cannot slip through in one language only.
describe('the app’s real « can’t undo » sentences', () => {
  const load = (files: Record<string, unknown>) => files;
  const fr = load(import.meta.glob('../i18n/fr/*.json', { eager: true, import: 'default' }));
  const ar = load(import.meta.glob('../i18n/ar/*.json', { eager: true, import: 'default' }));
  const at = (files: Record<string, unknown>, lang: string, path: string) => path.split('.').reduce<unknown>(
    (node, k) => (node as Record<string, unknown>)[k], files[`../i18n/${lang}/${path.split('.')[0]}.json`] && { [path.split('.')[0]!]: files[`../i18n/${lang}/${path.split('.')[0]}.json`] }) as string;
  const KEYS = [
    'ventes.postConfirm.locked', 'ventes.creditPostConfirm.locked', 'documents.forever.body', 'views.chatter.deleteNoteBody',
    'achats.form.lockConfirm.body', 'offline.delete.body', 'paie.post.pin',
    'ventes.newInvoice.leave.body', 'projet.timer.discard', 'inventaire.counts.sheet.readOnly',
  ];
  it.each(KEYS)('%s is « Irréversible » in French and in Arabic', (key) => {
    for (const [lang, files] of [['fr', fr], ['ar', ar]] as const) {
      const text = at(files, lang, key);
      expect(text, `${lang} ${key}`).toBeTruthy();
      document.body.innerHTML = '<div class="o-webclient"><p></p></div>';
      const p = document.querySelector('p')!;
      p.textContent = text;
      expect(noteKind(p, () => true), `${lang}: ${text}`).toBe('final');
    }
  });
});
