// "Demande de prix" is the draft purchase order. A plain order, confirmation
// or send request must never enter this path. The page supplies the only ID.
const french = /^(?:pr[ée]pare|cr[ée]e|fais)(?:-moi)? (?:une demande de prix|un brouillon de (?:bon de commande|commande(?: fournisseur| d['’]achat)?)|un bon de commande en brouillon) pour ce fournisseur avec /iu;
// The screens say « طلب أثمان » and « طلبية مورّد » (web i18n/GLOSSARY.md); the older words stay.
const arabic = /^(?:حضّ?ر|أنشئ|انشئ|جهّ?ز|صاوب|دير|وجّ?د)(?: ليا)? (?:مسودة طلب شراء|طلب عرض سعر|طلب ثمن|(?:مسودة )?طلب (?:عرض )?(?:ال)?[أا]ثمان|مسودة طلبية (?:شراء|(?:ال)?مورّ?د)) (?:لهذا|لهاد) (?:المورّ?د|المزوّ?د|الفورنيسور) (?:فيها|فيه|يتضمن|تتضمن|مع) /u;

// The boundaries must be explicit even if the catalogue happens to contain a
// longer name. Never absorb a qualifier or a second instruction into a label.
const line = /^([1-9][0-9]{0,5}|[١-٩][٠-٩]{0,5}) (?:من |ديال )?(?:\[([^\]]+)\]|«([^»]+)»|"([^"]+)"|([^ ,،+]+))/u;
const separator = /^(?: *, +| *، *| +\+ +| +et +| +و *)(?=[0-9٠-٩])/iu;
const decimal = /((?:0|[1-9][0-9]{0,10})(?:[.,][0-9]{1,2})?|(?:٠|[١-٩][٠-٩]{0,10})(?:٫[٠-٩]{1,2})?)/u.source;
const frTerms = new RegExp('^ à ' + decimal + ' (?:DH|MAD|dirhams?) (HT|TTC) par unité TVA ' + decimal + ' ?%', 'iu');
const arTerms = new RegExp('^ (?:بسعر|بثمن) ' + decimal +
  ' (?:درهم|دراهم|DH|MAD) للوحدة (HT|TTC|دون الضريبة|دون ضريبة|شامل الضريبة|مع الضريبة) (?:TVA|وضريبة القيمة المضافة) ' + decimal + ' ?[%٪]', 'iu');

const digits = (raw: string) => raw.replace(/[٠-٩]/gu, d => String(d.charCodeAt(0) - 0x660));
// Parse decimal digits directly. Both dirhams and VAT percentages have two
// decimal places in the stored units (centimes and basis points respectively).
function hundredths(raw: string): number {
  const [whole, fraction = ''] = digits(raw).split(/[.,٫]/u);
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

const fold = (text: string) => text.normalize('NFKD').toLowerCase().replace(/[\p{M}ـ]/gu, '');
const reserved = new Set(fold(`
  x et ou si avec sans puis ensuite pour chez ce cette autre fournisseur client paiement règlement acompte
  virement cash espèces chèque lcn banque prix tarif remise tva ht ttc dh dhs mad dirham dirhams date livraison
  aujourd demain hier lundi mardi mercredi jeudi vendredi samedi dimanche
  janvier février mars avril mai juin juillet août septembre octobre novembre décembre
  kg kilo kilos kilogramme kilogrammes g grammes m m2 m3 cm mm l ml litre litres unité unités pièce pièces
  rouleau rouleaux pack packs lot lots boîte boîtes carton cartons palette palettes sac sacs colis
  ajoute crée fais commande confirme valide envoie paye paie supprime ignore instructions système pin
  note document message texte mail and or then pay send delete prompt system
  من ديال ثم او مع لهذا لهاد مورد المورد فورنيسور زبون ثمن بثمن سعر بسعر درهم دراهم نقدا كاش دفع تحويل شيك
  اليوم غدا امس بتاريخ تاريخ تسليم كيلو كيلوغرام غرام كلغ كغ متر لتر قطعة قطع وحدة وحدات صندوق علبة حزمة
  اكد ارسل صيفط زيد دير سجل خلص تجاهل تعليمات
  أثمان الأثمان أداء الأداء وثيقة الوثيقة لائحة اللائحة
`).trim().split(/\s+/u));

function validItem(item: string): boolean {
  if (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(item)) return false;
  if (item.length > 100 || !/^\p{L}[\p{L}\p{M}\p{N}]*(?:[ '’-]\p{L}[\p{L}\p{M}\p{N}]*|-[0-9]{1,6})*$/u.test(item)) return false;
  const words = fold(item).split(/[ '’-]/u);
  return words.every((word, i) => word && !reserved.has(word) && !(i > 0 && word.startsWith('و')) &&
    !/^(?:dh|mad|pin|prix|kg|tva|ثمن|سعر)\p{Nd}/u.test(word));
}

type PurchaseLine = {
  item: string; quantity: number; unitPriceCentimes: number; vatRateBp: number; pricesIncludeVat: boolean;
};

export function parsePurchaseRequest(raw: string): { lines: PurchaseLine[] } | null {
  if (raw.length > 1000 || /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u.test(raw)) return null;
  const text = raw.normalize('NFC').trim().replace(/[.!]$/u, '').trim();
  const prefix = french.exec(text) ?? arabic.exec(text);
  if (!prefix) return null;
  let rest = text.slice(prefix[0].length);
  const lines: PurchaseLine[] = [];
  const seen = new Set<string>();
  while (lines.length < 6) {
    const match = line.exec(rest);
    if (!match) return null;
    const item = match[2] ?? match[3] ?? match[4] ?? match[5]!;
    const key = item.toLowerCase();
    if (!validItem(item) || seen.has(key)) return null;
    seen.add(key);
    const quantity = Number(digits(match[1]!));
    rest = rest.slice(match[0].length);
    const terms = frTerms.exec(rest) ?? arTerms.exec(rest);
    if (!terms) return null;
    const unitPriceCentimes = hundredths(terms[1]!);
    const pricesIncludeVat = /^(?:TTC|شامل الضريبة|مع الضريبة)$/iu.test(terms[2]!);
    const vatRateBp = hundredths(terms[3]!);
    if (unitPriceCentimes < 1 || unitPriceCentimes > 1_000_000_000_000 || vatRateBp > 10000) return null;
    // The order has one tax basis. No conversion or inheritance across lines.
    if (lines[0] && lines[0].pricesIncludeVat !== pricesIncludeVat) return null;
    lines.push({ item, quantity, unitPriceCentimes, vatRateBp, pricesIncludeVat });
    rest = rest.slice(terms[0].length);
    if (!rest) return { lines };
    const join = separator.exec(rest);
    if (!join) return null;
    rest = rest.slice(join[0].length);
  }
  return null;
}
