// Explanations, warnings and errors are folded behind a small mark that the person taps to read:
// « i » for an explanation, « Attention », « Irréversible » and « Erreur » for the others (Boss, 2027-01-02, as in COMPAK).
// Done from the page itself, so every screen and every new sentence gets it without being rewritten. Only words the app
// wrote are folded (they are looked up in the translations) and live errors: never what a person or a supplier typed.
// To keep one message written out, put `data-written` on it or on a box around it.
import type { i18n as I18n } from 'i18next';
import './fold-notes.css';

export type NoteKind = 'info' | 'warn' | 'final' | 'error';

/** Where folding applies: the signed-in app and its dialogs. Sign-in, terms and consent stay written out. */
const ROOTS = '.o-webclient, .o-dialog-backdrop';
/** Never folded: things you press or pick, headings, table figures, menus, conversations, pop-ups that go away,
 *  agreements you accept, papers shown as they will be sent, the « i » that is already there (InfoHint), and the
 *  strips that say how the account or the connection stands (trial, payment, offline). */
const SKIP = [
  'a', 'button', 'label', 'summary', 'select', 'option', 'textarea', 'td', 'th', 'nav', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  '[data-written]', '[contenteditable]', '[role="menu"]', '[role="listbox"]', '[class*="__title"]', '[class*="toast"]',
  '[class*="chatter"]', '[class*="mo-asst"]', '[class*="mo-msg"]', '[class*="preview"]', '[class*="print"]', '[class*="mo-terms"]',
  '[class*="consent"]', '.mo-auth', '.o-info', '.o-plan-strip', '.mo-offline-bar', '.mo-offline-state',
  // the shared screen where workers sign in, a page that says why it is closed, the to-do list of the yearly tax file
  '[class*="o-ps-"]', '[data-no-access]', '.o-pa-dts-issues',
].join(', ');
/** A box holding any of these is not one message: its sentences are looked at one by one. */
const NOT_PLAIN = 'a, button, input, select, textarea, table, ul, dl, label, [role="button"]:not([data-fold])';

const FINAL_FR = /irréversible|définitivement|(choix|action|est|devient|sera) définiti(f|ve)\b|pour de bon|impossible de (le |la |les )?récupérer|revenir en arrière|n['’]est plus modifiable|ne (pourr(a|ont|ez)|peut|peuvent|sera|seront) plus (la |le |les |l['’])?(être )?(modifi|annul|supprim|corrig|récupér|affich|réactiv|choisi|valid|changer)|(une fois|après)[^.]{0,80}ne (pourra|peut|sera) plus|(sera|seront) perdue?s?(?![\p{L}])|ne (peut|pourra) pas être (annul|récupér)/iu;
// written without the short vowels, which are stripped before matching
const FINAL_AR = /لا رجعة|لا يمكن التراجع|نهائيا|(اختيار|قرار|الإجراء) نهائي|تصبح [^.]{0,30}نهائية|(لن يعود|لم يعد|لن يمكن|لن يكون بالإمكان|بعد(ها)? [^.]{0,40}(لا|لن))[^.]{0,40}(تعديل|إلغا|حذف|تغيي?ر|استعاد|استرجاع|تفعيل|اختيار|عرض)|(تعديل|إلغا)[^.]{0,30}بعد الآن|لا يتغير بعد الآن|(لن|لا) ت(ت)?عرض[^.]{0,30}مجددا|(سيضيع|ستضيع|ستفقد|سيفقد)/u;
/** Not help: how things stand (« nothing yet », « switched off », a date, « A · B ») or a line that points at what to do
 *  (« ci-dessous »). It is what the page shows, so it stays written out. */
const STAYS = /^(Aucune?(?![\p{L}])|Rien à|Pas de |Pas encore|لا يوجد|لا توجد|لا شيء)|désactivée?s? pour|non activée|indisponibles?(?![\p{L}])|pas encore disponible|ci-(dessus|dessous)| · |\d{2}\/\d{2}\/\d{4}|معطلة? ل|غير مفعل|غير متاح|أدناه|أعلاه/u;
/** « Number of days before it is deleted for good » describes a setting; nothing is about to happen. */
const COUNTS = /^(Nombre de|عدد)/u;
const ERROR_BOX = '[role="alert"], [data-tone="danger"], [data-tone="error"], [class*="--danger"], [class*="__error"], [class*="--error"], [class*="refusal"]';
const WARN_BOX = '[data-tone="warning"], [data-tone="warn"], [class*="warn"], [class*="caution"], .mo-late-banner, .o-send__alert, .o-mp-price__alert';
/** A list of things to fix: folded whole, under the message that announces it. */
const PROBLEMS = '[class*="issue"], [class*="refusal"], [class*="problem"], [class*="warnings"], [class*="__errors"]';
const LABEL: Record<NoteKind, [fr: string, ar: string]> = {
  info: ['Explication', 'شرح'], warn: ['Attention', 'تنبيه'], final: ['Irréversible', 'لا رجعة فيه'], error: ['Erreur', 'خطأ'],
};

const flat = (s: string) => s.replace(/<\/?\w+\s*\/?>/g, '').replace(/[\s  ]+/g, ' ').trim();
const sentencesOf = (s: string) => s.split(/(?<=[.!?؟…])\s+(?=[A-ZÀ-Ý«\p{Script=Arabic}])/u);
const isFinal = (text: string) => FINAL_FR.test(text) || FINAL_AR.test(text.replace(/[\u064B-\u0652]/g, ''));
/** Arabic says in four words what French says in five or six. */
const enough = (text: string) => text.split(' ').length >= (/\p{Script=Arabic}/u.test(text) ? 4 : 5);

/** Is this text written by the app? Built from the translations that are loaded. */
export function appSentences(catalogue: unknown): (text: string) => boolean {
  const exact = new Set<string>();
  const patterns: RegExp[] = [];
  const add = (raw: string) => {
    for (const part of [flat(raw), ...sentencesOf(flat(raw))]) {
      if (!part.includes('{{')) exact.add(part);
      else if (part.replace(/\{\{.*?\}\}/g, '').trim().length >= 12) {
        patterns.push(new RegExp(`^${part.split(/\{\{.*?\}\}/).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*?')}$`));
      }
    }
  };
  const walk = (node: unknown) => {
    if (typeof node === 'string') add(node);
    else if (node && typeof node === 'object') Object.values(node).forEach(walk);
  };
  walk(catalogue);
  const known = new Map<string, boolean>();
  const one = (s: string) => exact.has(s) || patterns.some((p) => p.test(s));
  return (text) => {
    let yes = known.get(text);
    if (yes === undefined) known.set(text, (yes = one(text) || sentencesOf(text).every(one)));
    return yes;
  };
}

/** Is this the text that one of these controls points at (aria-describedby)? */
const describes = (el: Element, controls: string) => el.id !== ''
  && [...el.ownerDocument.querySelectorAll(controls)].some((c) => c.getAttribute('aria-describedby')!.split(' ').includes(el.id));
/** A text that a field marked wrong points at is that field's error, whatever box it sits in. */
const explainsWrongField = (el: Element) => describes(el, '[aria-invalid="true"][aria-describedby]');
/** Why something cannot be saved or done yet: a warning, not help. */
const saysWhyNot = (el: Element) => describes(el, 'button:disabled[aria-describedby]');

/** What kind of message an element is, or null when it stays as it is. */
export function noteKind(el: Element, isAppSentence: (text: string) => boolean): NoteKind | null {
  if (el.matches('ul, ol')) return listKind(el, isAppSentence);
  if (!el.closest(ROOTS) || el.closest(SKIP) || el.querySelector(NOT_PLAIN)) return null;
  // one message, not a card of several: only a warning or error box may wrap its single paragraph
  if (el.querySelectorAll('p, div, li, ol').length > (el.matches(`${ERROR_BOX}, ${WARN_BOX}`) ? 1 : 0)) return null;
  const text = flat(el.textContent ?? '');
  if (text.split(' ').length < 3 || text.length > 900) return null;
  const error = el.closest(ERROR_BOX) !== null || explainsWrongField(el);
  // a short instruction (« Ajoutez un produit. ») stays written out
  const warn = !error && (el.closest(WARN_BOX) !== null || (enough(text) && saysWhyNot(el)));
  // a question (« Annuler la commande ? ») is what a pop-up asks: it always stays written out
  if (/[?؟]\s*[»”)]?$/.test(text)) return null;
  if (!error && !warn && !((enough(text) || isFinal(text)) && /[.!…]\s*[»”)]?$/.test(text))) return null;
  // the app's own words only; a live error is a message whatever its words (the server can name a record in it)
  if (!isAppSentence(text) && el.closest('[role="alert"]') === null) return null;
  if (isFinal(text) && !COUNTS.test(text) && !el.closest('[role="alert"]')) return 'final';
  if (error) return 'error';
  if (warn) return 'warn';
  return STAYS.test(text) ? null : 'info';
}

/** A list folds as one: a list of things to fix, or numbered steps and explanations written in sentences. */
function listKind(list: Element, isAppSentence: (text: string) => boolean): NoteKind | null {
  if (!list.closest(ROOTS) || list.closest(SKIP) || list.querySelector('a, button, input, select, textarea, table, label')) return null;
  const items = [...list.children].map((li) => flat(li.textContent ?? ''));
  if (items.length === 0 || !items.some(isAppSentence)) return null;
  if (list.matches(PROBLEMS)) return 'warn';
  return items.every((t) => /[.!…]\s*[»”)]?$/.test(t)) ? 'info' : null;
}

const CANDIDATES = 'p, div, small, li, ul, ol, span';

function unmark(el: Element) {
  if (el.hasAttribute('data-fold-role')) el.removeAttribute('role');
  for (const a of ['data-fold', 'data-fold-open', 'data-fold-more', 'data-fold-label', 'data-fold-role', 'tabindex', 'aria-expanded', 'aria-label']) el.removeAttribute(a);
}

/** Closed, the mark is named by its word; not when a field or button reads this text as its description. */
function name(el: HTMLElement) {
  const referenced = el.id !== '' && el.ownerDocument.querySelector(`[aria-describedby~="${CSS.escape(el.id)}"], [aria-labelledby~="${CSS.escape(el.id)}"]`);
  if (el.dataset.foldOpen === 'true' || referenced) el.removeAttribute('aria-label');
  else el.setAttribute('aria-label', el.dataset.foldLabel ?? '');
}

function mark(el: HTMLElement, kind: NoteKind, arabic: boolean) {
  const label = LABEL[kind][arabic ? 1 : 0];
  if (el.dataset.fold !== kind || el.dataset.foldLabel !== label) {
    el.dataset.fold = kind;
    el.dataset.foldOpen ??= 'false';
    el.dataset.foldLabel = label;
    el.tabIndex = 0;
    // the app's own role (alert, status) is left alone
    if (!el.hasAttribute('role')) { el.setAttribute('role', 'button'); el.setAttribute('data-fold-role', ''); }
  }
  el.setAttribute('aria-expanded', el.dataset.foldOpen ?? 'false');
  name(el);
}

/** Hidden by the app's own layout (on a narrow window, say)? Folding must never bring it back. */
function hiddenByApp(el: HTMLElement) {
  const note = el.dataset.fold;
  if (note) delete el.dataset.fold; // our own styles set « display »: read what the app gives it
  const hidden = getComputedStyle(el).display === 'none';
  if (note) el.dataset.fold = note;
  return hidden;
}

/** Marks every message under `root`. Two explanations side by side share one mark. */
export function foldNotes(root: ParentNode, isAppSentence: (text: string) => boolean, arabic = false) {
  const found = new Map<HTMLElement, NoteKind>();
  for (const el of root.querySelectorAll<HTMLElement>(CANDIDATES)) {
    if (el.parentElement?.closest('ul[data-fold-found], ol[data-fold-found]')) continue; // folded with its list
    const kind = noteKind(el, isAppSentence);
    if (!kind || hiddenByApp(el)) continue;
    // the outermost element that is the message holds the mark
    if (!found.has(el.parentElement?.closest<HTMLElement>('[data-fold-found]') ?? el)) {
      found.set(el, kind);
      el.setAttribute('data-fold-found', '');
    }
  }
  for (const el of root.querySelectorAll<HTMLElement>('[data-fold]')) if (!found.has(el)) unmark(el);
  for (const el of found.keys()) el.removeAttribute('data-fold-found');
  // in page order, so each one can look at the message just above it
  for (const [el, own] of found) {
    const before = (el.previousElementSibling as HTMLElement | null)?.dataset.fold as NoteKind | undefined;
    const list = el.matches('ul, ol');
    // a list goes with the message that announces it; two explanations in a row share one mark
    const joins = before !== undefined && (list || (own === 'info' && before === 'info'));
    mark(el, joins ? before : own, arabic);
    el.toggleAttribute('data-fold-more', joins);
  }
}

/** Opens or closes a folded message. */
export function toggleNote(el: HTMLElement) {
  const open = el.dataset.foldOpen !== 'true';
  for (let n: HTMLElement | null = el; n && n.dataset.fold; n = n.nextElementSibling as HTMLElement | null) {
    if (n !== el && !n.hasAttribute('data-fold-more')) break;
    n.dataset.foldOpen = String(open);
    n.setAttribute('aria-expanded', String(open));
    name(n);
  }
}

/** Starts folding for the life of the page. */
export function startFoldingNotes(i18n: I18n) {
  let isAppSentence: ((text: string) => boolean) | null = null;
  let queued = false;
  const run = () => {
    queued = false;
    const language = i18n.language || 'fr';
    isAppSentence ??= appSentences(i18n.store.data[language]);
    foldNotes(document.body, isAppSentence, language.startsWith('ar'));
  };
  const soon = () => { if (!queued) { queued = true; requestAnimationFrame(run); } };
  const reload = () => { isAppSentence = null; soon(); };
  i18n.on('loaded', reload);
  i18n.on('languageChanged', reload);
  i18n.store.on('added', reload);
  new MutationObserver(soon).observe(document.body, {
    subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'role', 'data-tone', 'aria-invalid', 'disabled'],
  });
  // before the screen's own handlers: reading a message never presses the row or card around it
  const press = (e: Event) => {
    const el = (e.target as Element | null)?.closest<HTMLElement>('[data-fold]');
    if (!el || (e instanceof KeyboardEvent && (e.key !== 'Enter' && e.key !== ' '))) return;
    e.preventDefault();
    e.stopPropagation();
    toggleNote(el);
  };
  document.addEventListener('click', press, true);
  document.addEventListener('keydown', press, true);
  addEventListener('resize', soon); // what the app shows can change with the width
  soon();
}
