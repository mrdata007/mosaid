// Shared by both homepages and both product pages. All amounts are illustrative whole dirhams.
import fr, { pitch as frPitch } from './pages/finance-fr.mjs';
import ar, { pitch as arPitch } from './pages/finance-ar.mjs';

const paths = {
  week: 'M4 6h16v15H4zM8 3v5m8-5v5M4 11h16M8 15h2m3 0h2',
  invoice: 'M5 3h14v18l-3-2-4 2-4-2-3 2zM9 8h6m-6 5h4',
  cheque: 'M3 5h18v14H3zM7 9h4m-4 5h2m4 1 4-4m-1 4h2',
  curve: 'M3 4v16h18M5 12l5-5 5 8 6-9',
  message: 'M4 4h16v13H9l-5 4zM8 9h8m-8 4h5',
  arrow: 'M4 12h16m-7-7 7 7-7 7',
  warn: 'M12 3 2 20h20ZM12 9v4m0 3v.3',
  pause: 'M9 5v14m6-14v14',
  play: 'M7 5v14l11-7z',
  repeat: 'M4 10a8 8 0 1 1 1 7M4 4v6h6',
};
const icon = key => `<svg class="mf-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[key]}"/></svg>`;
const ltr = str => `<bdi dir="ltr">${str}</bdi>`;
const group = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const bills = [
  ['FA-104', '15/10', 60, 12400],
  ['FA-119', '22/10', 53, 7800],
  ['FA-127', '28/10', 47, 4400],
];
const cheque = 8400;
const lcn = 6600;
const open = 1600;
const prior = 14000;
const received = 7200;
const payable = 25800;
const shortfall = prior + received - payable;
const views = ['week', 'invoice', 'cheque', 'curve'];

// The line runs from S1 to S13. Its two colours meet at the actual zero crossing.
// Keep the gradient, grid and curve in one coordinate space, including on small screens.
function forecast(t, money, rtl) {
  const balances = [16000, 23500, 18000, 20500, 11500, prior, shortfall, 7800, 14800, 12300, 23200, 20900, 27700];
  const y = amount => 120 - amount / 250;
  const line = balances.slice(1).reduce((d, value, i) => {
    const x = i * 50;
    return d + ` C${x + 20} ${y(balances[i])} ${x + 30} ${y(value)} ${x + 50} ${y(value)}`;
  }, `M0 ${y(balances[0])}`);
  const slips = [
    [t('Solde S6', 'رصيد الأسبوع 6'), prior, ''],
    [ltr('FA-208'), received, '+'],
    [ltr('FF-91'), payable, '−'],
  ];
  return `<div class="mf-trough">
      <span>${icon('warn')}${t('Semaine 7', 'الأسبوع 7')} <bdi dir="ltr">25/01 – 31/01</bdi></span>
      <strong>${money(shortfall)}</strong>
    </div>
    <div class="mf-plot" aria-hidden="true">
      <svg viewBox="0 0 600 160" preserveAspectRatio="none" class="mf-chart">
        <defs>
          <linearGradient id="mf-ink" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="160">
            <stop offset=".75" class="mf-blue"/><stop offset=".75" class="mf-orange"/>
          </linearGradient>
          <linearGradient id="mf-volume" x1="0" y1="0" x2="0" y2="1">
            <stop class="mf-blue" stop-opacity=".22"/><stop offset="1" class="mf-blue" stop-opacity="0"/>
          </linearGradient>
        </defs>
        <path class="mf-guide" d="M0 20H600M0 70H600"/>
        <rect class="mf-alert-zone" x="275" width="50" height="160" rx="5"/>
        <path class="mf-zero" d="M0 120H600"/>
        <g${rtl ? ' transform="translate(600 0) scale(-1 1)"' : ''}>
          <path class="mf-fill" fill="url(#mf-volume)" d="${line} V120 H0 Z"/>
          <path class="mf-line" stroke="url(#mf-ink)" pathLength="1" d="${line}"/>
        </g>
      </svg>
      <i class="mf-dot"></i><span class="mf-zero-label">0</span>
    </div>
    <div class="mf-ticks" aria-hidden="true">${balances.map((_, i) => `<span>${rtl ? ltr(i + 1) : 'S' + (i + 1)}</span>`).join('')}</div>
    <ul class="mf-slips">${slips.map(([label, amount, sign]) => `<li>${label}<strong>${money(amount, sign)}</strong></li>`).join('')}</ul>`;
}

function citations(t) {
  const survey = 'https://h24info.ma/economie/tpme-enquete-impe-difficultes-structurelles/';
  const bank = 'https://ecoactu.ma/wp-content/uploads/2025/11/DSSMP-2024-.pdf#page=53';
  return `<aside class="mf-sources" aria-label="${t('Repères au Maroc', 'أرقام من المغرب')}">
    <p>${t('En 2025, 70 % des 670 entreprises interrogées ont signalé des retards de paiement.', 'في 2025، أفادت 70٪ من أصل 670 مقاولة شملها الاستطلاع بتأخّر الأداء.')} <a href="${survey}" hreflang="fr">${t('Enquête IMPE, H24Info', 'استطلاع الهيئة المغربية للمقاولات <span>الصغرى جدًا، <bdi dir="ltr">H24Info</bdi></span>')}</a></p>
    <p>${t('En compensation interbancaire en 2024, 3,23 % des chèques et 12,96 % des LCN ont été rejetés.', 'في 2024، بلغت نسبة الرفض في المقاصة بين البنوك 3,23٪ للشيكات و12,96٪ للكمبيالات.')} <a href="${bank}" hreflang="fr">${t('Bank Al‑Maghrib, p. 53', 'بنك المغرب، ص. 53')}</a></p>
  </aside>`;
}

export function renderFinance(lang, dedicated) {
  const rtl = lang === 'ar';
  const t = (f, a) => rtl ? a : f;
  const page = t(fr, ar);
  const pitch = t(frPitch, arPitch);
  const money = (amount, sign = '') => {
    const value = (amount < 0 ? '−' : sign) + group(Math.abs(amount));
    return rtl ? `<span class="mf-amount">${ltr(value)} درهم</span>` : ltr(value + ' DH');
  };
  const tag = dedicated ? 'h1' : 'h2';
  const heading = (dedicated ? page.h1 : pitch.title).replace(t('dans votre poche.', 'في جيبك.'), '<em>$&</em>');
  const labels = t(['Synthèse', 'Créances', 'Chèques et LCN', '13 semaines'], ['الملخص', 'مستحقات الزبناء', 'الشيكات والكمبيالات', '13 أسبوعًا']);
  const titles = t(['Synthèse hebdomadaire', 'Créances clients', 'Chèques et LCN', 'Prévision de trésorerie (13 semaines)'],
                   ['ملخص أسبوعي', 'مستحقات الزبناء', 'الشيكات والكمبيالات', 'توقعات الخزينة (13 أسبوعًا)']);
  const notes = [
    t('Du 14 au 20 décembre 2026', 'من 14 إلى 20 دجنبر 2026'),
    t('Factures classées par jours de retard', 'الفواتير حسب عدد أيام التأخّر'),
    t('Suivi des effets reçus cette semaine', 'تتبّع الأوراق التجارية الواردة المستحقة هذا الأسبوع'),
    t('Estimation d’après les documents saisis', 'تقدير مبني على الوثائق المسجّلة'),
  ];
  const totals = [
    [t('Retards clients de plus de 45 jours', 'مستحقات متأخّرة بأكثر من 45 يومًا'), '15/10 – 28/10', bills.reduce((n, b) => n + b[3], 0)],
    [t('Factures fournisseurs à payer', 'فواتير المورّدين للأداء'), '18/12', 18600],
    [t('Chèques et LCN à encaisser', 'شيكات وكمبيالات للتحصيل'), '17/12 – 18/12', cheque + lcn],
    [t('LCN émises à décaisser', 'كمبيالات صادرة للأداء'), '16/12', 4200],
  ];
  const weekly = `<ul class="mf-totals">${totals.map(([name, date, value]) =>
    `<li><span>${name}<small>${ltr(date)}</small></span><strong data-total="${value}">${money(value)}</strong></li>`
  ).join('')}</ul>`;
  const invoices = `<ol class="mf-bills">${bills.map(([ref, date, days, value]) =>
    `<li>${ltr(ref)}<small>${ltr(date)}</small><span>${days} ${t('jours', 'يومًا')}</span><strong>${money(value)}</strong></li>`
  ).join('')}</ol>
    <div class="mf-draft"><strong>${icon('message')}${t('Brouillon de relance', 'مسوّدة تذكير بالأداء')}</strong>
      <p>${t(`Bonjour, il reste ${money(bills[0][3])} sur la facture FA-104 échue le 15/10. Quand prévoyez-vous le règlement ?`,
          `السلام عليكم، تبقّى ${money(bills[0][3])} من الفاتورة ${ltr('FA-104')} المستحقّة يوم ${ltr('15/10')}. متى تتوقّعون أداء هذا المبلغ؟`)}</p>
    </div>`;
  const rejected = t('Rejeté', 'مرفوض');
  const portfolio = `<ol class="mf-timeline">
      <li><span>${ltr('17/12')} · ${t('Chèque', 'شيك')} ${ltr('CH-817')}</span><strong>${money(cheque)}</strong>
        <span class="mf-flip"><span class="mf-old" aria-hidden="true">${t('Déposé', 'مودَع')}</span><span class="mf-rejected">${icon('warn')}${rejected}</span></span>
      </li>
      <li><span>${ltr('18/12')} · ${t('LCN', 'كمبيالة')} ${ltr('LC-28')}</span><strong>${money(lcn)}</strong><span>${t('En attente', 'قيد الانتظار')}</span></li>
    </ol>
    <div class="mf-balance">
      <p>${t('Reste dû sur la facture', 'المتبقّي من الفاتورة')} ${ltr('FA-150')}</p>
      <div>${money(open)} ${icon('arrow')} <strong>${money(open + cheque)}</strong></div>
      <small>${t('Après enregistrement du rejet du chèque CH-817.', `بعد تسجيل رفض الشيك ${ltr('CH-817')}.`)}</small>
    </div>`;
  const scenes = [weekly, invoices, portfolio, forecast(t, money, rtl)];
  const tab = (key, i) => `<a href="#mf-${key}" id="mt-${key}" aria-label="${titles[i]}">${icon(key)}${labels[i]}</a>`;
  const scene = (key, i) => `<div class="mf-scene" id="mf-${key}">
        <h${dedicated ? 2 : 3}>${titles[i]}</h${dedicated ? 2 : 3}>
        <p class="mf-note">${notes[i]}</p>
        ${scenes[i]}
      </div>`;
  const more = dedicated ? '' : `<a class="mf-more" href="${page.file}">${pitch.more} ${icon('arrow')}</a>`;
  return `<section id="mosaid-finance" class="mf" aria-labelledby="mf-title">
  <div class="mf-inner">
    <div class="mf-copy">
      <div class="mf-brand"><svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true"><path fill="currentColor" d="M0 13 8 5v21H0zm10-5 8-8v26h-8zm10 9 8-8v17h-8z"/></svg><bdi dir="ltr">Mosaid Finance</bdi><small>Beta</small></div>
      <${tag} id="mf-title">${heading}</${tag}>
      <p class="mf-lead">${dedicated ? page.lead : pitch.lead}</p>
      <ul class="mf-proofs">${pitch.proofs.map((text, i) => `<li>${icon(['invoice','message','curve'][i])}${text}</li>`).join('')}</ul>
      <div class="mf-actions">
        <a class="btn btn--primary btn--lg" href="${t('inscription/', 'inscription/ar.html')}">${pitch.cta}</a>${more}
      </div>
      <p class="mf-access">${t('Accès selon activation, formule et droits.', 'حسب تفعيل الخدمة والاشتراك والصلاحيات.')}</p>
    </div>
    <div class="mf-stage">
      <div class="mf-demo" role="group" aria-label="${t('Démonstration de Mosaid Finance', 'عرض توضيحي لتطبيق Mosaid Finance')}" aria-describedby="mf-alt">
        <p id="mf-alt" class="sr-only">${t('Les échéances de la semaine, trois factures en retard avec un brouillon de relance, l’effet d’un chèque rejeté, puis un solde estimé à −4 600 DH en semaine 7.', 'مستحقّات الأسبوع، ثم ثلاث فواتير متأخّرة مع مسوّدة تذكير، ثم أثر رفض شيك، ثم رصيد تقديري سالب قدره 4 600 درهم في الأسبوع 7.')}</p>
        <div class="mf-toolbar">
          <strong>${icon('week')}${t('Lundi 14 décembre', 'الاثنين 14 دجنبر')}</strong>
          <span>2026</span>
          <button type="button" class="mf-toggle" aria-label="${t('Pause', 'إيقاف مؤقت')}" data-pause="${t('Pause', 'إيقاف مؤقت')}" data-play="${t('Reprendre', 'متابعة')}" data-repeat="${t('Rejouer', 'إعادة العرض')}">${icon('pause')}${icon('play')}${icon('repeat')}</button>
        </div>
        <div class="mf-tabs" aria-label="${t('Vues de la démonstration', 'شاشات العرض')}">${views.map(tab).join('')}</div>
        <div class="mf-scenes">${views.map(scene).join('\n      ')}</div>
        <div class="mf-progress" aria-hidden="true"></div>
      </div>
      <p class="mf-example">${t('Données d’exemple', 'بيانات توضيحية')}</p>
    </div>
    <div class="mf-future">
      <strong>${t('Bientôt', 'قريبًا')}</strong>
      <p>${t('Mosaid IA préparera vos documents et vos relances pour approbation. À venir aussi, le rapprochement bancaire, les échéances TVA et CNSS et la marge par chantier.', 'سيحضّر Mosaid IA الوثائق ورسائل التذكير لتراجعها وتوافق عليها. ونعمل أيضًا على المطابقة البنكية، ومواعيد الضريبة على القيمة المضافة والضمان الاجتماعي، وهامش كل ورش.')}</p>
    </div>
    ${citations(t)}
  </div>
</section>`;
}
