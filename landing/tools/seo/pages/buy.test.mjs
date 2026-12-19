// The nine French "logiciel" pages after fr-buy.mjs (SEO plan 2026-12-17, step 6).
//   node --test landing/tools/seo/pages/buy.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fr from './fr.mjs';
import { TARGET } from './fr-buy.mjs';

const plain = (html) => String(html).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
const pages = Object.keys(TARGET).map((file) => fr.find((p) => p.file === file));
const textOf = (p) => plain(`${p.h1} ${p.lead} ${p.sections.map((s) => `${s.h2} ${s.body ?? ''}`).join(' ')} ${p.faq.flat().join(' ')}`);

test('every target page exists', () => {
  assert.equal(pages.filter(Boolean).length, Object.keys(TARGET).length);
});

test('titles under 60 characters, descriptions under 155, one distinct target in each title', () => {
  for (const p of pages) {
    assert.ok(p.title.length < 60, `${p.file}: title ${p.title.length}`);
    assert.ok(p.description.length < 155, `${p.file}: description ${p.description.length}`);
    assert.ok(p.title.toLowerCase().includes(TARGET[p.file].toLowerCase()), `${p.file}: target "${TARGET[p.file]}" not in title`);
  }
  assert.equal(new Set(Object.values(TARGET).map((t) => t.toLowerCase())).size, pages.length);
  assert.equal(new Set(pages.map((p) => p.title)).size, pages.length);
});

test('each page shows a real app screen, Mosaid Finance with its Beta tag, the prices and the sign-up steps', () => {
  for (const p of pages) {
    const ids = p.sections.map((s) => s.id);
    assert.ok(p.sections.some((s) => s.image?.src?.startsWith('img/shots/')), `${p.file}: no app screen`);
    const fin = p.sections.find((s) => s.id === 'mosaid-finance');
    assert.ok(fin, `${p.file}: no Mosaid Finance section`);
    assert.match(fin.h2, /Mosaid Finance<\/bdi> <small class="tag-beta">Beta<\/small>/);
    assert.ok(fin.body.includes('href="mosaid-finance.html"'));
    assert.ok(ids.includes('prix'), `${p.file}: no price section`);
    const steps = p.sections.find((s) => s.id === 'creer-compte');
    assert.ok(steps?.body.includes('href="inscription/"'), `${p.file}: no sign-up step`);
    assert.equal(new Set(ids).size, ids.length, `${p.file}: duplicate section id`);
  }
});

test('prices and trial wording match tarifs.html', () => {
  for (const p of pages) {
    const text = textOf(p);
    for (const s of ['299 DH HT', '799 DH HT', '1 600 DH HT', 'Essai gratuit 7 jours (200 Crédits IA inclus, sans carte bancaire)', 'TVA 20 % en sus']) {
      assert.ok(text.includes(s), `${p.file}: missing "${s}"`);
    }
  }
});

test('5 to 9 buyer questions per page, none asked twice', () => {
  for (const p of pages) {
    assert.ok(p.faq.length >= 5 && p.faq.length <= 9, `${p.file}: ${p.faq.length} questions`);
    assert.equal(new Set(p.faq.map(([q]) => q)).size, p.faq.length, `${p.file}: duplicate question`);
  }
});

test('house rules: Western digits, no assistant nickname, no hosting, certification or rating claims', () => {
  for (const p of pages) {
    const text = `${p.title} ${p.description} ${textOf(p)}`;
    assert.doesNotMatch(text, /[٠-٩۰-۹]/, `${p.file}: Arabic-Indic digit`);
    assert.doesNotMatch(text, /\bSaid\b/, `${p.file}: say "Mosaid IA"`);
    assert.doesNotMatch(text, /CNDP|certifi|hébergé|héberge|avis clients|étoiles|\d+ clients/i, `${p.file}: forbidden claim`);
    assert.doesNotMatch(text, /Bêta/, `${p.file}: "Beta" has no circumflex`);
  }
});

test('deposit invoices are available (shipped #828), reminders can be automatic', () => {
  for (const p of pages) {
    const text = textOf(p);
    assert.doesNotMatch(text, /facture d’acompte est enregistrée|Factures d’acompte et de solde|Facture d’acompte : \d/, `${p.file}: invented deposit invoice example`);
    assert.doesNotMatch(text, /acompte[^.]*(Bientôt|arrivent bientôt)|Pas encore : la facture d’acompte/i, `${p.file}: deposit invoice still said to come later`);
    assert.doesNotMatch(text, /acompte[^.]*(depuis (une|la) commande|suivantes de la commande)/i, `${p.file}: say « bon de commande » for deposit invoices`);
    assert.doesNotMatch(text, /relances ne partent pas automatiquement/i, `${p.file}: reminders said never automatic`);
  }
  const fact = pages.find((p) => p.file === 'comptabilite-facturation-maroc.html');
  assert.match(textOf(fact), /facture d’acompte, en pourcentage ou en montant TTC\. Les factures suivantes du même bon de commande déduisent automatiquement l’acompte validé/);
  assert.match(textOf(fact), /Par défaut, Mosaid prépare les relances[^.]*\. Si le gérant choisit l’envoi automatique par e-mail/);
});

test('Mosaid Finance: the plan and rights hedge sits right after the 13-week forecast, no plan named', () => {
  for (const p of pages) {
    const body = p.sections.find((s) => s.id === 'mosaid-finance').body;
    assert.match(body, /Prévision de trésorerie sur 13 semaines<\/strong>, avec et sans les encaissements attendus\.<\/li><\/ul>\n<p>Les pages disponibles dépendent de la formule et des droits de chacun\./);
    assert.doesNotMatch(body, /Basic|Pro\b|Marchés/, `${p.file}: plan named in the Finance block`);
  }
});
