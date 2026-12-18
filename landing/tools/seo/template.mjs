// HTML of one topic page of the public site. Used by tools/seo/build.mjs; the content is in tools/seo/pages/.
// Same header, footer, fonts and scripts as index.html / ar.html, so the pages look and behave alike.

import { signupOf } from './signup.mjs';

export const SITE = 'https://mosaid.ma';
export const urlOf = (file) => `${SITE}/${file.replace(/(^|\/)index\.html$/, '$1')}`;

// The one inline script of the site: deploy/caddy/Caddyfile allows it by hash, so this line must not change.
const JS_FLAG = "<script>document.documentElement.classList.add('js')</script>";

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const trialText = (text, lang) => lang === 'ar' ? esc(text).replace(/\d+/g, '<bdi dir="ltr">$&</bdi>') : esc(text);
export const plain = (html) => String(html).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

// French typography: no break before ? ! : ; » and after «. Applied to text only, never inside tags.
const frenchSpaces = (html) =>
  html.split(/(<[^>]+>)/).map((part) => (part.startsWith('<') ? part : part.replace(/ ([?!;:»])/g, ' $1').replace(/« /g, '« '))).join('');

const ICONS = {
  chev: '<path d="M6 9l6 6 6-6"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
};
const icon = (name, cls = 'icon') => `<svg class="${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const sprite = `<svg class="u-abs" width="0" height="0" aria-hidden="true">${Object.entries(ICONS)
  .map(([k, v]) => `<symbol id="i-${k}" viewBox="0 0 24 24">${v}</symbol>`)
  .join('')}</svg>`;

// WhatsApp demo button (number and prefilled text per language); same markup as index.html / ar.html.
const WA_ICON = '<svg class="wa-ico" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path fill="currentColor" d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38a9.9 9.9 0 0 0 4.74 1.21c5.46 0 9.91-4.45 9.91-9.91S17.5 2 12.04 2Zm0 18.15c-1.48 0-2.93-.4-4.2-1.15l-.3-.18-3.12.82.83-3.04-.2-.31a8.2 8.2 0 0 1-1.26-4.38c0-4.54 3.7-8.23 8.25-8.23s8.23 3.69 8.23 8.23-3.7 8.24-8.23 8.24Zm4.52-6.16c-.25-.12-1.47-.72-1.69-.81-.23-.08-.39-.12-.56.12-.17.25-.64.81-.78.97-.14.17-.29.19-.54.06-.25-.12-1.05-.39-2-1.23-.74-.66-1.23-1.47-1.38-1.72-.14-.25-.02-.38.11-.5.11-.11.25-.29.37-.43.12-.15.17-.25.25-.41.08-.17.04-.31-.02-.43-.06-.12-.56-1.34-.76-1.84-.2-.48-.41-.42-.56-.43h-.48c-.17 0-.43.06-.66.31-.23.25-.87.85-.87 2.07s.89 2.4 1.01 2.56c.12.17 1.75 2.67 4.23 3.74.59.26 1.05.41 1.41.52.59.19 1.13.16 1.56.1.48-.07 1.47-.6 1.67-1.18.21-.58.21-1.07.14-1.18-.06-.1-.23-.16-.48-.29Z"/></svg>';
const waBtn = (c, cls = '') => `<a class="btn btn--wa${cls} btn--lg" href="https://wa.me/212660904166?text=${encodeURIComponent(c.wa[1])}" target="_blank" rel="noopener" data-cta="whatsapp">${WA_ICON}${esc(c.wa[0])}</a>`;

// Words and links of the header and footer, per language.
const CHROME = {
  fr: {
    dir: 'ltr', locale: 'fr_MA', home: './', homeLabel: 'Mosaid, accueil', homeName: 'Accueil', signupHref: 'inscription/',
    skip: 'Aller au contenu', navLabel: 'Navigation principale', openMenu: 'Ouvrir le menu', login: 'Se connecter',
    wa: ['Demander une démo sur WhatsApp', 'Bonjour, je souhaite une démo de Mosaid.'],
    cta: 'Créer mon compte', announce: 'Essai gratuit 7 jours (200 Crédits IA inclus, sans carte bancaire)', pricing: ['tarifs.html', 'Tarifs'],
    crumbs: 'Fil d’Ariane', toc: 'Sur cette page', faq: 'Questions fréquentes', related: 'À lire aussi',
    endTitle: 'Essayez avec vos propres pièces', endText: 'Essai gratuit 7 jours (200 Crédits IA inclus, sans carte bancaire).',
    signupMore: 'Voir le module',
    articles: ['articles/index.html', 'Articles'], actus: ['actualites/index.html', 'Actualités'], published: (date) => `Publié le ${date} par l’équipe Mosaid`, revised: (date) => `mis à jour le ${date}`, sources: 'Sources',
    disclaimer: 'Article d’information générale. Les textes et les montants peuvent changer : vérifiez la version en vigueur et demandez conseil pour votre situation.',
    legalLink: 'Mentions légales',
    menus: [
      ['mega-produit', 'Solutions', [
        ['logiciel-gestion-commerciale-negoce.html', 'Ventes et négoce'],
        ['logiciel-gestion-stock-achats.html', 'Achats et stock'],
        ['logiciel-paie-maroc.html', 'Paie'],
        ['logiciel-cheques-lcn-maroc.html', 'Chèques et LCN'],
        ['comptabilite-facturation-maroc.html', 'Facturation et TVA'],
        ['logiciel-erp-maroc.html', 'ERP pour PME'],
        ['ia-pour-les-entreprises.html', 'IA pour les entreprises'],
        ['connecteurs.html', 'Imports et connecteurs'],
        ['securite-donnees.html', 'Sécurité et données'],
      ]],
      ['mega-solutions', 'Métiers', [
        ['logiciel-marches-publics-maroc.html', 'Marchés publics'],
        ['logiciel-btp-suivi-chantier.html', 'Chantiers et BTP'],
        ['logiciel-gestion-production-atelier.html', 'Fabrication et atelier'],
        ['guide-marches-publics-maroc.html', 'Guide des marchés publics'],
      ]],
    ],
    footer: [
      ['Modules', [
        ['logiciel-gestion-commerciale-negoce.html', 'Ventes et négoce'],
        ['logiciel-gestion-stock-achats.html', 'Achats et stock'],
        ['logiciel-paie-maroc.html', 'Paie'],
        ['logiciel-cheques-lcn-maroc.html', 'Chèques et LCN'],
        ['comptabilite-facturation-maroc.html', 'Facturation et gestion de TVA'],
        ['logiciel-erp-maroc.html', 'Logiciel ERP Maroc'],
      ]],
      ['Métiers', [
        ['secteurs/index.html', 'Tous les secteurs au Maroc'],
        ['logiciel-marches-publics-maroc.html', 'Logiciel marchés publics Maroc'],
        ['logiciel-btp-suivi-chantier.html', 'Logiciel gestion de chantier BTP'],
        ['logiciel-gestion-production-atelier.html', 'Logiciel gestion de production'],
        ['connecteurs.html', 'Imports et connecteurs'],
      ]],
      ['Ressources et guides', [['outils/index.html', 'Outils et calculateurs gratuits'], ['modeles/index.html', 'Modèles Excel gratuits'], ['guides/index.html', 'Guides PME Maroc 2026'], ['comparatifs/index.html', 'Comparatifs ERP Maroc'], ['maroc/index.html', 'PME par région au Maroc'], ['ia-pour-les-entreprises.html', 'IA pour les PME'], ['guide-marches-publics-maroc.html', 'Guide et lexique des marchés publics']]],
      ['Accès', [['inscription/', 'Créer mon compte'], ['tarifs.html', 'Tarifs'], ['securite-donnees.html', 'Sécurité et données'], ['https://app.mosaid.ma/', 'Se connecter']]],
      ['Société', [['mailto:contact@mosaid.ma', 'Contactez l’équipe']]],
    ],
    langTitle: 'Langue', liLabel: 'Mosaid sur LinkedIn', contact: 'Contact', legal: '© 2026 Mosaid, édité par RISMA Technologies SASU. Cookies de mesure uniquement avec votre accord.',
  },
  ar: {
    dir: 'rtl', locale: 'ar_MA', home: 'ar.html', homeLabel: 'Mosaid، الصفحة الرئيسية', homeName: 'الرئيسية', signupHref: 'inscription/ar.html',
    skip: 'الانتقال إلى المحتوى', navLabel: 'التصفح الرئيسي', openMenu: 'فتح القائمة', login: 'تسجيل الدخول',
    wa: ['اطلب عرضاً على واتساب', 'السلام عليكم، أريد عرضاً تجريبياً لـ Mosaid.'],
    cta: 'أنشئ حسابي', announce: 'تجربة مجانية لمدة 7 أيام (تشمل 200 رصيد للذكاء الاصطناعي، دون بطاقة بنكية)', pricing: ['ar-tarifs.html', 'الأسعار'],
    crumbs: 'مسار التصفح', toc: 'في هذه الصفحة', faq: 'أسئلة متكررة', related: 'اقرأ أيضاً',
    endTitle: 'جرّبه على وثائق مقاولتك', endText: 'تجربة مجانية لمدة 7 أيام (تشمل 200 رصيد للذكاء الاصطناعي، دون بطاقة بنكية).',
    signupMore: 'تعرّف على الوحدة',
    articles: ['articles/ar.html', 'مقالات'], actus: ['actualites/index.html', 'Actualités', 'français uniquement'], published: (date) => `نشره فريق Mosaid يوم ${date}`, revised: (date) => `وحُيّن يوم ${date}`, sources: 'المصادر',
    disclaimer: 'هذا المقال للإخبار العام. قد تتغير النصوص والمبالغ: تحقق من الصيغة الجاري بها العمل واستشر مختصاً في حالتك.',
    legalLink: 'إشعارات قانونية',
    menus: [
      ['mega-produit', 'الحلول', [
        ['ar-mabiate-tijara.html', 'المبيعات والتجارة'],
        ['ar-moushtarayat-makhzoun.html', 'المشتريات والمخزون'],
        ['ar-oujour-paie.html', 'الأجور والرواتب'],
        ['ar-cheques-lcn.html', 'الشيكات والكمبيالات'],
        ['ar-mouhasaba-fawtara.html', 'الفوترة والضريبة'],
        ['ar-erp.html', 'برنامج تسيير المقاولة (ERP)'],
        ['ar-rabt.html', 'الاستيراد والربط'],
        ['ar-amn-al-bayanat.html', 'أمن المعطيات'],
      ]],
      ['mega-solutions', 'المهن', [
        ['ar-safaqat-oumoumia.html', 'الصفقات العمومية'],
        ['ar-awrach-btp.html', 'الأوراش والبناء'],
        ['ar-tasnii-warcha.html', 'التصنيع والورشة'],
      ]],
    ],
    footer: [
      ['الوحدات', [
        ['ar-mabiate-tijara.html', 'المبيعات والتجارة'],
        ['ar-moushtarayat-makhzoun.html', 'المشتريات والمخزون'],
        ['ar-oujour-paie.html', 'الأجور والرواتب'],
        ['ar-cheques-lcn.html', 'الشيكات والكمبيالات'],
        ['ar-mouhasaba-fawtara.html', 'الفوترة والضريبة'],
        ['ar-erp.html', 'برنامج ERP'],
      ]],
      ['المهن', [
        ['ar-safaqat-oumoumia.html', 'الصفقات العمومية'],
        ['ar-awrach-btp.html', 'الأوراش والبناء'],
        ['ar-tasnii-warcha.html', 'التصنيع والورشة'],
        ['ar-rabt.html', 'الاستيراد والربط'],
      ]],
      ['الولوج', [['inscription/ar.html', 'أنشئ حسابي'], ['ar-tarifs.html', 'الأسعار'], ['ar-amn-al-bayanat.html', 'أمن المعطيات'], ['https://app.mosaid.ma/', 'تسجيل الدخول']]],
      ['الشركة', [['mailto:contact@mosaid.ma', 'راسل الفريق']]],
    ],
    langTitle: 'اللغة', liLabel: 'Mosaid على LinkedIn', contact: 'اتصل بنا', legal: '© 2026 Mosaid، من نشر شركة RISMA Technologies SASU. لا نستعمل ملفات تعريف الارتباط الخاصة بالقياس إلا بموافقتك.',
  },
  en: {
    dir: 'ltr', locale: 'en', home: './', homeLabel: 'Mosaid, home (French)', homeName: 'Home', signupHref: 'inscription/',
    skip: 'Skip to content', navLabel: 'Main navigation', openMenu: 'Open the menu', login: 'Sign in',
    wa: ['Request a demo on WhatsApp', 'Hello, I would like a demo of Mosaid.'],
    cta: 'Create my account', announce: '7-day free trial (200 AI credits included, no card required)', pricing: ['tarifs.html', 'Pricing (in French)'],
    crumbs: 'Breadcrumb', toc: 'On this page', faq: 'Frequently asked questions', related: 'Read next (in French)',
    endTitle: 'Try it on your own documents', endText: '7-day free trial (200 AI credits included, no card required).',
    articles: ['articles/index.html', 'Articles (French)'], actus: ['actualites/index.html', 'News (French)'],
    legalLink: 'Legal notice',
    menus: [
      ['mega-produit', 'Solutions (in French)', [['logiciel-erp-maroc.html', 'ERP software'], ['comptabilite-facturation-maroc.html', 'Invoicing and accounting'], ['logiciel-gestion-stock-achats.html', 'Stock and purchasing'], ['logiciel-paie-maroc.html', 'Payroll'], ['logiciel-cheques-lcn-maroc.html', 'Cheques and LCN']]],
      ['mega-solutions', 'Trades (in French)', [['logiciel-marches-publics-maroc.html', 'Public tenders'], ['logiciel-btp-suivi-chantier.html', 'Construction'], ['logiciel-gestion-production-atelier.html', 'Workshops']]],
    ],
    footer: [
      ['In French', [['logiciel-erp-maroc.html', 'ERP software'], ['logiciel-marches-publics-maroc.html', 'Public tenders'], ['comptabilite-facturation-maroc.html', 'Invoicing and accounting'], ['logiciel-paie-maroc.html', 'Payroll'], ['logiciel-cheques-lcn-maroc.html', 'Cheques and LCN']]],
      ['Access', [['inscription/', 'Create my account (French form)'], ['https://app.mosaid.ma/', 'Sign in']]],
      ['Company', [['mailto:contact@mosaid.ma', 'Write to the team']]],
    ],
    langTitle: 'Language', liLabel: 'Mosaid on LinkedIn', contact: 'Contact', legal: '© 2026 Mosaid, published by RISMA Technologies SASU. Measurement cookies are used only with your consent.',
  },
};

const LI_URL = 'https://www.linkedin.com/company/147073685';
const LI_ICON = '<svg class="li-ico" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path fill="#0A66C2" d="M20.45 20.45h-3.56v-5.57c0-1.33-.03-3.04-1.85-3.04-1.85 0-2.14 1.45-2.14 2.94v5.67H9.35V9h3.41v1.56h.05c.48-.9 1.64-1.85 3.37-1.85 3.6 0 4.27 2.37 4.27 5.46v6.28ZM5.34 7.43a2.06 2.06 0 1 1 0-4.12 2.06 2.06 0 0 1 0 4.12ZM7.12 20.45H3.56V9h3.56v11.45ZM22.22 0H1.77C.79 0 0 .77 0 1.73v20.54C0 23.23.79 24 1.77 24h20.45c.98 0 1.78-.77 1.78-1.73V1.73C24 .77 23.2 0 22.22 0Z"/></svg>';
const liLink = (label) => `<a class="foot__li" href="${LI_URL}" target="_blank" rel="noopener" aria-label="${label}">${LI_ICON}</a>`;
const LANG_LINKS = [['fr', './', 'Français'], ['ar', 'ar.html', 'العربية'], ['en', 'erp-software-morocco.html', 'English']];

// The tools and Excel templates exist in French only: their Arabic language entry says so instead of sending the
// visitor to the Arabic homepage, where the tool or template task would be lost (#440).
const frOnly = (page) => /^(outils|modeles|actualites)\//.test(page.file) && !page.alternates?.ar;
const langItem = (page, l, href, label) => (l === 'ar' && frOnly(page)
  ? `<span class="lang-na" lang="ar" title="Cette page n’existe qu’en français">${label} <small lang="fr">(français uniquement)</small></span>`
  : `<a href="${page.alternates?.[l] ?? href}" lang="${l}" hreflang="${l}">${label}</a>`);

// A third word = the page exists in French only (« Actualités » from the Arabic pages, same wording as #440).
const link = ([href, label, note]) => `<li><a href="${href}"${href === 'demo.html' || href === 'ar-demo.html' ? ' data-demo' : ''}${note ? ' lang="fr" hreflang="fr"' : ''}>${esc(label)}${note ? ` <small>(${esc(note)})</small>` : ''}</a></li>`;

// One top bar everywhere (Ali, 2026-11-28): French and Arabic pages reuse the header and the phone menu of
// their homepage (index.html / ar.html), so clicking a top-bar link never changes the menu. In-page anchors of
// the homepage become pages (or the homepage section); language links of the page are added to the phone menu.
import { readFileSync as readHome } from 'node:fs';
import { fileURLToPath as homePath } from 'node:url';
const HOME_FILE = { fr: 'index.html', ar: 'ar.html' };
const HOME_ANCHOR = {
  fr: { '#connecteurs': 'connecteurs.html', '#securite': 'securite-donnees.html' },
  ar: { '#connecteurs': 'ar-rabt.html', '#securite': 'ar-amn-al-bayanat.html' },
};
function homeChrome(lang) {
  const file = HOME_FILE[lang];
  if (!file) return null;
  const html = readHome(homePath(new URL(`../../${file}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
  const head = html.match(/<header class="nav" id="nav">[\s\S]*?<\/header>/)?.[0];
  const panel = html.match(/<div class="mpanel" id="mpanel">[\s\S]*?\r?\n<\/div>/)?.[0];
  if (!head || !panel) throw new Error(`top bar not found in ${file}`);
  const fix = (h) => h.replace(/href="(#[a-z][a-z-]*)"/g, (m, a) => (a.startsWith('#i-') || a === '#navigation' ? m : `href="${HOME_ANCHOR[lang][a] ?? `${lang === 'ar' ? 'ar.html' : './'}${a}`}"`));
  // Icons the homepage menu uses that this template's sprite lacks: copied from the homepage's sprite.
  const used = new Set([...`${head}${panel}`.matchAll(/href="#i-([a-z-]+)"/g)].map((m) => m[1]).filter((k) => !(k in ICONS)));
  const symbols = [...used].map((k) => {
    const sym = html.match(new RegExp(`<symbol id="i-${k}"[\\s\\S]*?</symbol>`))?.[0];
    if (!sym) throw new Error(`icon i-${k} not found in ${file}`);
    return sym;
  });
  const extra = symbols.length ? `<svg class="u-abs" width="0" height="0" aria-hidden="true">${symbols.join('')}</svg>` : '';
  // The homepage's own language link is replaced by the page's language links (header()).
  const ownLang = /\r?\n {2}<a href="(?:\.\/|ar\.html|erp-software-morocco\.html)"[^>]*>[^<]*<\/a>/g;
  return { head: fix(head), panel: fix(panel.replace(ownLang, '')), extra };
}

function header(c, page) {
  const menus = c.menus
    .map(([id, label, items]) => `<li class="nav__item"><button type="button" aria-expanded="false" aria-controls="${id}">${esc(label)} ${icon('chev', 'icon chev')}</button><div class="mega" id="${id}"><div><ul class="mega__list">${items.map(link).join('')}</ul></div></div></li>`)
    .join('');
  const mobile = c.menus.map(([, label, items]) => `<details><summary>${esc(label)} ${icon('chev', 'icon chev')}</summary><ul>${items.map(link).join('')}</ul></details>`).join('');
  const [priceHref, priceLabel] = c.pricing;
  const home = homeChrome(page.lang);
  if (home) {
    const langs = LANG_LINKS.filter(([l]) => l !== page.lang).map(([l, h, label]) => langItem(page, l, h, label)).join('\n  ');
    const panel = home.panel.replace(/\r?\n {2}<a href="https:\/\/app\.mosaid\.ma\/">/, `\n  ${langs}\n  <a href="https://app.mosaid.ma/">`);
    return `${home.extra}${home.head.replace(/\r\n/g, '\n')}\n\n${panel.replace(/\r\n/g, '\n')}`;
  }
  return `<header class="nav" id="nav">
  <div class="announce"><div><a href="${c.signupHref}" data-cta="signup"><span>${trialText(c.announce, page.lang)}</span> <svg class="icon arrow-flip" width="16" height="16" aria-hidden="true"><use href="#i-arrow"/></svg></a></div></div>
  <div class="nav__row">
    <a class="nav__box nav__logo" href="${c.home}" aria-label="${esc(c.homeLabel)}"><img src="img/mosaid_horizontal_color.svg" alt="Mosaid" width="152" height="44"></a>
    <nav class="nav__box nav__links" aria-label="${esc(c.navLabel)}">
      <ul class="nav__menu">${menus}<li class="nav__item"><a href="${priceHref}">${esc(priceLabel)}</a></li><li class="nav__item"><a href="${c.articles[0]}">${esc(c.articles[1])}</a></li></ul>
      <a class="nav__login" href="https://app.mosaid.ma/">${esc(c.login)}</a>
    </nav>
    <div class="nav__box nav__cta"><a class="btn btn--primary" href="${c.signupHref}" data-cta="signup">${esc(c.cta)}</a></div>
    <noscript><a href="#navigation">Menu</a></noscript>
    <button class="nav__box nav__burger" type="button" aria-expanded="false" aria-controls="mpanel" aria-label="${esc(c.openMenu)}">${icon('menu')}</button>
  </div>
</header>

<div class="mpanel" id="mpanel">
  ${mobile}
  <a href="${priceHref}">${esc(priceLabel)}</a>
  <a href="${c.articles[0]}">${esc(c.articles[1])}</a>
  ${LANG_LINKS.filter(([l]) => l !== page.lang).map(([l, home, label]) => `<a href="${page.alternates?.[l] ?? home}" lang="${l}" hreflang="${l}">${label}</a>`).join('\n  ')}
  <a href="https://app.mosaid.ma/">${esc(c.login)}</a>
  <a class="btn btn--primary btn--lg" href="${c.signupHref}" data-cta="signup">${esc(c.cta)}</a>
</div>`;
}

function footer(c, page) {
  // The articles list goes with the last "company" column.
  const columns = c.footer.map(([title, items], i) => [title, i === c.footer.length - 1 ? [c.articles, c.actus, ...items] : items]);
  const cols = columns.map(([title, items]) => `<div><h3>${esc(title)}</h3><ul>${items.map(link).join('')}</ul></div>`).join('\n      ');
  // The language links go to the same topic in the other language when the page has one.
  const langs = LANG_LINKS.map(([l, home, label]) => {
    if (l === 'ar' && frOnly(page)) return `<li>${langItem(page, l, home, label)}</li>`;
    const href = page.alternates?.[l] ?? home;
    return `<li><a href="${l === page.lang ? page.file : href}" lang="${l}"${l === page.lang ? ' aria-current="page"' : ` hreflang="${l}"`}>${label}</a></li>`;
  }).join('');
  return `<footer class="foot" id="navigation">
  <div class="wrap">
    <div class="foot__cols">
      ${cols}
      <div><h3>${esc(c.langTitle)}</h3><ul>${langs}</ul></div>
    </div>
    <div class="foot__base">
      <img src="img/mosaid_horizontal_color.svg" alt="Mosaid" width="300" height="87" loading="lazy">
      <div class="foot__legal">
        <nav aria-label="${esc(c.contact)}"><a href="mailto:contact@mosaid.ma"><bdi>contact@mosaid.ma</bdi></a> · <a href="legal.html" hreflang="fr">${esc(c.legalLink)}</a> ${liLink(c.liLabel)}</nav>
        <span>${esc(c.legal)}</span>
      </div>
    </div>
  </div>
</footer>`;
}

function structuredData(page, c, crumbs) {
  const url = urlOf(page.file);
  const graph = [
    { '@type': 'Organization', '@id': `${SITE}/#organization`, name: 'Mosaid', url: `${SITE}/`, logo: `${SITE}/img/mosaid_horizontal_color.svg`, legalName: 'RISMA Technologies', email: 'contact@mosaid.ma', address: { '@type': 'PostalAddress', addressLocality: 'Casablanca', addressCountry: 'MA' }, sameAs: [LI_URL] },
    { '@type': 'WebSite', '@id': `${SITE}/#website`, url: `${SITE}/`, name: 'Mosaid', publisher: { '@id': `${SITE}/#organization` }, inLanguage: ['fr', 'ar', 'en'] },
    {
      '@type': 'WebPage', '@id': `${url}#webpage`, url, name: page.title, description: page.description, inLanguage: page.lang,
      isPartOf: { '@id': `${SITE}/#website` }, about: { '@id': `${SITE}/#software` }, breadcrumb: { '@id': `${url}#breadcrumb` }, dateModified: page.modified ?? page.updated,
    },
    {
      '@type': 'BreadcrumbList', '@id': `${url}#breadcrumb`,
      itemListElement: crumbs.map(([file, name], i) => ({ '@type': 'ListItem', position: i + 1, name, item: urlOf(file) })),
    },
    {
      '@type': 'SoftwareApplication', '@id': `${SITE}/#software`, name: 'Mosaid', url: `${SITE}/`, applicationCategory: 'BusinessApplication', operatingSystem: 'Web', publisher: { '@id': `${SITE}/#organization` },
      offers: { '@type': 'AggregateOffer', url: `${SITE}/${page.lang === 'ar' ? 'ar-tarifs' : 'tarifs'}.html`, priceCurrency: 'MAD', lowPrice: 299, highPrice: 1600, offerCount: 3 },
    },
  ];
  if (page.webApp) {
    graph.push({
      '@type': 'WebApplication', '@id': `${url}#tool`, name: plain(page.h1), description: page.description, url, inLanguage: page.lang,
      applicationCategory: 'BusinessApplication', operatingSystem: 'Web', isAccessibleForFree: true,
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'MAD' }, publisher: { '@id': `${SITE}/#organization` },
    });
  }
  if (page.article) {
    graph.push({
      '@type': 'Article', '@id': `${url}#article`, headline: plain(page.h1), description: page.description, inLanguage: page.lang,
      datePublished: page.published ?? page.updated, dateModified: page.modified ?? page.updated, mainEntityOfPage: { '@id': `${url}#webpage` },
      author: { '@id': `${SITE}/#organization` }, publisher: { '@id': `${SITE}/#organization` }, image: `${SITE}/img/og/mosaid-${page.lang}.png`,
    });
  }
  if (page.faq?.length) {
    graph.push({
      '@type': 'FAQPage', '@id': `${url}#faq`, inLanguage: page.lang,
      mainEntity: page.faq.map(([q, a]) => ({ '@type': 'Question', name: plain(q), acceptedAnswer: { '@type': 'Answer', text: plain(a) } })),
    });
  }
  const terms = page.sections.flatMap((s) => (s.terms ?? []).map((t) => [s, t]));
  if (terms.length) {
    graph.push({
      '@type': 'DefinedTermSet', '@id': `${url}#lexique`, name: page.h1, inLanguage: page.lang,
      hasDefinedTerm: terms.map(([, [id, name, text]]) => ({ '@type': 'DefinedTerm', '@id': `${url}#${id}`, name: plain(name), description: plain(text) })),
    });
  }
  return JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }, null, 1).replace(/</g, '\\u003c');
}

const dateOf = (c, d) => new Intl.DateTimeFormat(c.locale.replace('_', '-'), { dateStyle: 'long', timeZone: 'UTC', numberingSystem: 'latn' }).format(new Date(d));

// Compact sign-up block placed after the first section of an article or guide (no pop-up, no script, no layout shift).
const signupBlock = (c, s, href, attrs, lang) => `<aside class="sgn" aria-label="${esc(c.cta)}">
      <p class="sgn__t"><strong>${s.title}</strong> <span>${esc(s.text)} ${trialText(c.endText, lang)}</span></p>
      <p class="sgn__a"><a class="btn btn--primary" href="${href}"${attrs}>${esc(c.cta)}</a> <a class="sgn__more" href="${s.page}">${esc(c.signupMore)}</a></p>
    </aside>`;

function section(s) {
  const terms = s.terms ? `<div class="terms">${s.terms.map(([id, name, text]) => `<div class="term" id="${id}"><h3>${name}</h3><p>${text}</p></div>`).join('')}</div>` : '';
  const figure = s.image
    ? `<figure class="doc__fig"><img src="${s.image.src}" width="${s.image.width}" height="${s.image.height}" alt="${esc(s.image.alt)}" loading="lazy" decoding="async"><figcaption>${s.image.caption}</figcaption></figure>`
    : '';
  return `<section class="doc__sec" id="${s.id}" aria-labelledby="h-${s.id}">
      <h2 id="h-${s.id}">${s.h2}</h2>
      ${s.body ?? ''}${terms}${figure}
    </section>`;
}

// "Publié le …" of an article; when it was updated later (page.modified, else page.updated when page.published is set), says so too.
function dateLine(page, c) {
  const first = page.published ?? page.updated;
  const last = page.modified ?? page.updated;
  if (first === last) return `<time datetime="${first}">${c.published(dateOf(c, first))}</time>`;
  return `<time datetime="${first}">${c.published(dateOf(c, first))}</time>, <time datetime="${last}">${c.revised(dateOf(c, last))}</time>`;
}

export function renderPage(page, pages, stamp, dialogs = {}) {
  // The request dialog of the home page in the same language; without it (English) the buttons open demo.html.
  const dialog = dialogs[page.lang] ?? '';
  const c = CHROME[page.lang];
  // Articles and guides: contextual sign-up blocks, and every sign-up link of the page says where the visitor came from.
  const signup = signupOf(page);
  // 1574: a product page may name the plan its visitors most likely want (page.signupFormule: basic | pro | marches); the
  // sign-up page pre-selects it (inscription/signup.js), the visitor can still change it.
  const signupQuery = [signup ? `source=${signup.source}` : '', page.signupFormule ? `formule=${page.signupFormule}` : ''].filter(Boolean).join('&amp;');
  const signupHref = signupQuery ? `${c.signupHref}?${signupQuery}` : c.signupHref;
  const signupAttrs = signup ? ` data-cta="signup" data-source="${signup.source}"` : ' data-cta="signup"';
  const url = urlOf(page.file);
  const crumbs = [[c.home === './' ? 'index.html' : c.home, c.homeName], ...(page.parent ? [[page.parent, pages.find((p) => p.file === page.parent).crumb]] : []), [page.file, page.crumb]];
  const alternates = page.alternates ? { ...page.alternates, [page.lang]: page.file } : null;
  // A page that is not in the sitemap (actualites/article.html, one address for every post) states no language alternate.
  const hreflang = page.noSitemap ? '' : alternates
    ? Object.entries(alternates).sort().map(([l, f]) => `<link rel="alternate" hreflang="${l}" href="${urlOf(f)}">`).concat(`<link rel="alternate" hreflang="x-default" href="${urlOf(alternates.fr ?? page.file)}">`).join('\n')
    : `<link rel="alternate" hreflang="${page.lang}" href="${url}">`;
  const ogImage = `${SITE}/img/og/mosaid-${page.lang === 'ar' ? 'ar' : 'fr'}.png`;
  const ogAlt = { ar: 'Mosaid، برنامج تسيير للمقاولات المغربية', fr: 'Mosaid, logiciel de gestion pour les PME au Maroc', en: 'Mosaid, business software for small companies in Morocco (picture in French)' }[page.lang];
  const fonts = page.lang === 'ar'
    ? ['ibm-plex-sans-arabic-arabic-700-normal', 'ibm-plex-sans-arabic-arabic-400-normal']
    : ['archivo-latin-var'];
  const related = (page.related ?? []).map((f) => pages.find((p) => p.file === f));
  const toc = page.sections.map((s) => `<li><a href="#${s.id}">${s.toc ?? s.h2}</a></li>`).join('') + (page.faq?.length ? `<li><a href="#faq">${c.faq}</a></li>` : '');
  const breadcrumb = `<nav class="crumbs" aria-label="${esc(c.crumbs)}"><ol>${crumbs.map(([f, n], i) => (i === crumbs.length - 1 ? `<li aria-current="page">${esc(n)}</li>` : `<li><a href="${f === 'index.html' ? './' : f}">${esc(n)}</a></li>`)).join('')}</ol></nav>`;
  const hero = page.hero ?? `<div class="doc__head">
    <div class="wrap doc__wrap">
      ${breadcrumb}
      <h1>${page.h1}</h1>
      <p class="doc__lead">${page.lead}</p>
      ${page.article ? `<p class="doc__date">${dateLine(page, c)}</p>` : ''}
      <p class="doc__actions"><a class="btn btn--primary btn--lg" href="${signupHref}"${signupAttrs}>${esc(c.cta)}</a> ${waBtn(c)} <a class="btn btn--ghost btn--lg" href="${c.pricing[0]}">${esc(c.pricing[1])}</a></p>
    </div>
  </div>`;
  const body = `
<main id="main" class="doc">
  ${hero}
  <div class="wrap doc__wrap">${page.hero ? `\n    ${breadcrumb}` : ''}
    ${page.noToc ? '' : `<nav class="toc" aria-label="${esc(c.toc)}"><p class="toc__h">${esc(c.toc)}</p><ul>${toc}</ul></nav>`}
    ${page.sections.map(section).map((html, i) => (signup && i === 0 ? `${html}\n    ${signupBlock(c, signup, signupHref, signupAttrs, page.lang)}` : html)).join('\n    ')}
    ${page.faq?.length ? `<section class="doc__sec faq" id="faq" aria-labelledby="h-faq"><h2 id="h-faq">${esc(c.faq)}</h2>${page.faq.map(([q, a]) => `<details><summary>${q}</summary><p>${a}</p></details>`).join('')}</section>` : ''}
    ${page.sources?.length ? `<section class="doc__sec sources" id="sources" aria-labelledby="h-sources"><h2 id="h-sources">${c.sources}</h2><ul>${page.sources.map((x) => `<li><bdi>${esc(x)}</bdi></li>`).join('')}</ul></section>` : ''}
    ${page.article ? `<p class="doc__note">${c.disclaimer}</p>` : ''}
    ${related.length ? `<section class="doc__sec" aria-labelledby="h-related"><h2 id="h-related">${esc(c.related)}</h2><ul class="related">${related.map((p) => `<li><a href="${p.file}"><strong>${p.card[0]}</strong><span>${p.card[1]}</span></a></li>`).join('')}</ul></section>` : ''}
    <aside class="doc__end"><h2>${page.end ? esc(page.end[0]) : signup ? signup.title : esc(c.endTitle)}</h2><p>${page.end ? trialText(page.end[1], page.lang) : signup ? `${esc(signup.text)} ${trialText(c.endText, page.lang)}` : trialText(c.endText, page.lang)}</p><a class="btn btn--light btn--lg" href="${signupHref}"${signupAttrs}>${esc(c.cta)}</a> ${waBtn(c, ' btn--wa-dark')}</aside>
  </div>
</main>`;
  const html = `<!doctype html>
<html lang="${page.lang}" dir="${c.dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="strict-origin-when-cross-origin">
<title>${esc(page.title)}</title>
<meta name="description" content="${esc(page.description)}">
<meta name="theme-color" content="#F1EEFF">
<link rel="canonical" href="${url}">
${hreflang}
<link rel="icon" href="img/mosaid_favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="img/favicon_180.png">
<meta property="og:title" content="${esc(page.title)}">
<meta property="og:description" content="${esc(page.description)}">
<meta property="og:type" content="${page.article ? 'article' : 'website'}">
<meta property="og:site_name" content="Mosaid">
<meta property="og:locale" content="${c.locale}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${ogImage}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(ogAlt)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(page.title)}">
<meta name="twitter:description" content="${esc(page.description)}">
<meta name="twitter:image" content="${ogImage}">
<meta name="twitter:image:alt" content="${esc(ogAlt)}">
<script type="application/ld+json">
${structuredData(page, c, crumbs)}
</script>
${fonts.map((f) => `<link rel="preload" href="fonts/${f}.woff2" as="font" type="font/woff2" crossorigin>`).join('\n')}
<link rel="stylesheet" href="styles.css?v=${stamp('styles.css')}">
<link rel="stylesheet" href="pages.css?v=${stamp('pages.css')}">
${[...(page.extraCss ?? []), ...(signup ? ['signup-cta.css'] : [])].map((f) => `<link rel="stylesheet" href="${f}?v=${stamp(f)}">\n`).join('')}${JS_FLAG}
<script src="consent.js?v=${stamp('consent.js')}" defer></script>
<script src="main.js?v=${stamp('main.js')}" defer></script>
${(page.extraJs ?? []).map((f) => `<script src="${f}?v=${stamp(f)}" defer></script>\n`).join('')}${dialog ? `<script src="form.js?v=${stamp('form.js')}" defer></script>
` : ''}</head>
<body>
<a class="skip" href="#main">${esc(c.skip)}</a>
${sprite}
${header(c, page)}
${page.hero ? body.replace(/^[ \t]+$/gm, '') : signupQuery ? body.replaceAll(`href="${c.signupHref}"`, `href="${signupHref}"`) : body}

${footer(c, page)}
${dialog}
</body>
</html>
`;
  const typed = page.lang === 'fr' ? html.replace(/(<main[\s\S]*<\/main>)/, (m) => frenchSpaces(m)) : html;
  return page.file.includes('/') ? fromFolder(typed) : typed;
}

/** In a page one folder down, local links and files are reached with "../". Anchors and full addresses stay. */
const fromFolder = (html) =>
  html.replace(/\s(href|src|srcset)="(?!(?:https?:|mailto:|tel:|data:|#|\/))([^"]*)"/g, (m, attr, ref) => ` ${attr}="../${ref === './' ? '' : ref}"`);
