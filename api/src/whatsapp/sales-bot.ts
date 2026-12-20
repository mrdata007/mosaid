// Mosaid WhatsApp sales qualification bot (replaces n8n workflow "Mosaid 05" — file kept in git until switchover).
// Only invoked for UNLINKED phone numbers inside Meta's 24-hour customer service window,
// using free-form text replies (NOT paid templates). Never logs phone numbers or message bodies.

export const SALES_BOT_WINDOW_SECONDS = 86_400; // 24 hours
export const SALES_BOT_MAX_PER_HOUR = 10;
export const SALES_BOT_MAX_PER_DAY = 30;
export const SALES_BOT_MAX_SEEN_IDS = 10_000;
export const SALES_BOT_MAX_TRACKED_SENDERS = 10_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const NUMERIC_TS_RE = /^[0-9]{1,15}$/;
const ARABIC_SCRIPT_RE = /[\u0621-\u064A\u0660-\u0669\u06F0-\u06F9]/;
const VERIFY_CODE_SPACE_HINT_RE = /\bmosaid[\s_-]+(?:(?=[0-9a-f]*[a-f])[0-9a-f]{4,12}|[0-9a-f]{6,12})\b/i;
const VERIFY_CODE_HYPHEN_HINT_RE = /\bmosaid-[a-z0-9]{4,12}\b/i;

export const SALES_BOT_TRIAL_URL_FR = 'https://mosaid.ma/inscription/';
export const SALES_BOT_DEMO_URL_FR = 'https://mosaid.ma/demo.html';
export const SALES_BOT_TRIAL_URL_AR = 'https://mosaid.ma/inscription/ar.html';
export const SALES_BOT_DEMO_URL_AR = 'https://mosaid.ma/ar-demo.html';

export const SALES_BOT_REPLIES = {
  menu:
    'Bonjour ! Bienvenue chez Mosaid (ERP PME Maroc).\n' +
    'Quel est votre métier ? Répondez par un chiffre :\n' +
    '1 — BTP / Chantiers\n' +
    '2 — Atelier (menuiserie, métallerie)\n' +
    '3 — Négoce / Quincaillerie / Stock\n' +
    '4 — Marchés publics',
  btp:
    'Parfait pour le BTP ! Découvrez nos écrans chantier, pointage téléphone et décomptes : https://mosaid.ma/secteurs/logiciel-btp-gros-oeuvre-suivi-chantier.html\n' +
    'Outil gratuit retenue de garantie 7 % : https://mosaid.ma/outils/calculateur-retenue-garantie-btp.html\n' +
    'Souhaitez-vous un essai gratuit de 7 jours ?',
  atelier:
    'Parfait pour votre atelier ! Voir Mosaid Fabrication : https://mosaid.ma/secteurs/logiciel-gestion-ateliers-menuiserie-metallerie.html\n' +
    'Calculateur devis & chutes gratuit : https://mosaid.ma/outils/calculateur-devis-marge-btp-atelier.html',
  negoce:
    'Parfait pour le négoce ! Tarifs gros/détail, crédit client, stock et LCN : https://mosaid.ma/secteurs/logiciel-quincaillerie-droguerie-materiaux-maroc.html',
  marches:
    'Parfait pour les marchés publics ! Simulateur prix de référence gratuit (décret 2-22-431) : https://mosaid.ma/outils/simulateur-prix-reference-marches-publics.html\n' +
    'Module Marchés publics : https://mosaid.ma/logiciel-marches-publics-maroc.html',
  trial:
    `Avec plaisir ! Démarrez votre essai gratuit de 7 jours ici : ${SALES_BOT_TRIAL_URL_FR}\n` +
    `Ou demandez une démo : ${SALES_BOT_DEMO_URL_FR}`,
} as const;

export const SALES_BOT_REPLIES_AR = {
  menu:
    'مرحبًا بكم في Mosaid (نظام تسيير المقاولات الصغرى والمتوسطة بالمغرب).\n' +
    'ما هو مجال نشاطكم؟ أجيبوا برقم:\n' +
    '1 — البناء والأشغال العمومية (BTP)\n' +
    '2 — ورشة (نجارة، حدادة، تصنيع)\n' +
    '3 — تجارة / عقاقير / مخزون\n' +
    '4 — الصفقات العمومية',
  btp:
    'ممتاز لقطاع البناء والأشغال! اطّلعوا على تتبع الأوراش والحضور والكشوفات: https://mosaid.ma/ar-awrach-btp.html\n' +
    'هل ترغبون في تجربة مجانية لمدة 7 أيام؟',
  atelier:
    'ممتاز لورشتكم! اطّلعوا على وحدة التصنيع والورشات: https://mosaid.ma/ar-tasnii-warcha.html\n' +
    'هل ترغبون في تجربة مجانية لمدة 7 أيام؟',
  negoce:
    'ممتاز لنشاطكم التجاري! تتبع الأسعار وائتمان الزبناء والمخزون والكمبيالات: https://mosaid.ma/ar-mabiate-tijara.html\n' +
    'هل ترغبون في تجربة مجانية لمدة 7 أيام؟',
  marches:
    'ممتاز للصفقات العمومية! اطّلعوا على وحدة الصفقات العمومية: https://mosaid.ma/ar-safaqat-oumoumia.html\n' +
    'هل ترغبون في تجربة مجانية لمدة 7 أيام؟',
  trial:
    `بكل سرور! ابدؤوا تجربتكم المجانية لمدة 7 أيام هنا: ${SALES_BOT_TRIAL_URL_AR}\n` +
    `أو اطلبوا عرضًا تجريبيًا: ${SALES_BOT_DEMO_URL_AR}`,
} as const;

/** Converts Arabic-Indic (٠-٩) and Eastern Arabic (۰-۹) digits to Western digits (0-9). */
export function normalizeSalesBotDigits(text: string): string {
  return text
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0));
}

function accentFold(text: string): string {
  return normalizeSalesBotDigits(text)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function hasArabicWord(text: string, words: readonly string[]): boolean {
  const padded = ` ${text.replace(/[\s.,!?;:،؟\-_()/"'«»]+/g, ' ')} `;
  return words.some((w) => padded.includes(` ${w} `));
}

/** True for potential/mistyped verification codes that must NEVER trigger a sales bot reply. */
export function isPotentialVerifyCodeText(rawText: string): boolean {
  const norm = accentFold(rawText).trim();
  return VERIFY_CODE_SPACE_HINT_RE.test(norm) || VERIFY_CODE_HYPHEN_HINT_RE.test(norm);
}

/**
 * Matches numeric choices 1-4 (including Arabic-Indic ١-٤), trial confirmations,
 * or strict word-boundary sector keywords in FR/AR; otherwise returns the menu.
 */
export function buildSalesBotReply(rawText: string): string {
  // Detect Arabic script OR Arabic-Indic / Eastern Arabic digits BEFORE normalizing to Western digits.
  const isAr = ARABIC_SCRIPT_RE.test(rawText);
  const trimmed = normalizeSalesBotDigits(rawText).trim();
  const norm = accentFold(trimmed);
  const replies = isAr ? SALES_BOT_REPLIES_AR : SALES_BOT_REPLIES;

  const strippedNorm = norm.replace(/[!?.:,;]+/g, ' ').trim().replace(/\s+/g, ' ');
  const strippedAr = trimmed.replace(/[!?.:,;،؟]+/g, ' ').trim().replace(/\s+/g, ' ');
  const normWithoutNoProblem = norm.replace(/\b(?:pas\s+de|aucun|sans)\s+probleme\b/g, ' ');
  const isDemoNegation =
    /\bne\b.*\bpas\b/.test(norm) ||
    /\b(?:marche\s+pas|fonctionne\s+pas|marche\s+plus|probleme|bug|erreur)\b/.test(normWithoutNoProblem) ||
    trimmed.includes('لا يعمل') ||
    trimmed.includes('مشكلة');
  const isTrialIntent =
    /\b(?:essai|essayer|inscription|inscrire|s['’]inscrire)\b/.test(norm) ||
    (!isDemoNegation &&
      (/^(?:demo|demande(?:r)?\s+de\s+demo)$/.test(strippedNorm) ||
        /\b(?:demande|demander|voir|veux|souhaite|une|la|un|pour)\b.*\bdemo\b/.test(norm))) ||
    /^(?:oui(?:\s+(?:merci|svp|s['’]il\s+vous\s+plait|volontiers))?|d['’]?accord|yes(?:\s+please)?)$/.test(strippedNorm) ||
    hasArabicWord(trimmed, ['تجربة', 'تجربه', 'جرب', 'تسجيل', 'التسجيل']) ||
    /^(?:نعم|موافق|أجل|اجل|ايوا|أيوا|بالتأكيد)(?:\s+(?:شكرا|شكراً|من\s+فضلك))?$/.test(strippedAr);

  if (isTrialIntent) {
    return replies.trial;
  }
  if (
    trimmed === '1' ||
    /\b(?:btp|chantier|chantiers)\b/.test(norm) ||
    hasArabicWord(trimmed, ['بناء', 'اوراش', 'أوراش', 'ورش', 'أشغال', 'اشغال'])
  ) {
    return replies.btp;
  }
  if (
    trimmed === '2' ||
    /\b(?:atelier|ateliers|menuiserie|menuisier|metallerie|metallier|fabrication)\b/.test(norm) ||
    hasArabicWord(trimmed, ['ورشة', 'ورشه', 'نجارة', 'نجاره', 'حدادة', 'حداده', 'تصنيع'])
  ) {
    return replies.atelier;
  }
  if (
    trimmed === '3' ||
    /\b(?:negoce|stock|quincaillerie|quincailler|droguerie)\b/.test(norm) ||
    hasArabicWord(trimmed, ['تجارة', 'تجاره', 'مخزون', 'عقاقير', 'جملة', 'جمله'])
  ) {
    return replies.negoce;
  }
  if (
    trimmed === '4' ||
    /^marches?$/.test(norm) ||
    /(?:^|[\s.,!?;:\-_()/])marchés?(?:$|[\s.,!?;:\-_()/])/i.test(trimmed) ||
    /\b(?:marches?\s+publics?|appels?\s+d['’]offres?)\b/.test(norm) ||
    hasArabicWord(trimmed, ['صفقات', 'صفقة', 'صفقه', 'عمومية', 'عموميه'])
  ) {
    return replies.marches;
  }
  return replies.menu;
}

/**
 * Meta 24-hour customer service window check:
 * timestamp must be present, numeric, not in the future, and at most 86400 seconds old.
 */
export function isWithinCustomerServiceWindow(
  timestampRaw: string | null | undefined,
  nowSec: number,
): boolean {
  if (typeof timestampRaw !== 'string') return false;
  const cleaned = timestampRaw.trim();
  if (!NUMERIC_TS_RE.test(cleaned)) return false;
  const msgTs = Number(cleaned);
  if (!Number.isSafeInteger(msgTs) || msgTs <= 0) return false;
  const age = nowSec - msgTs;
  return age >= 0 && age <= SALES_BOT_WINDOW_SECONDS;
}

export type SalesBotGateResult = 'ok' | 'duplicate' | 'throttled';

export interface SalesBotGuardOptions {
  maxPerHour?: number;
  maxPerDay?: number;
  maxSeenIds?: number;
  maxTrackedSenders?: number;
}

/**
 * Bounded in-memory deduplication (by provider_message_id) and per-HMAC-sender
 * sliding-window throttle (hourly + 24h daily cap).
 * Stores NO phone numbers, NO message bodies, and NO secrets.
 */
export class SalesBotGuard {
  private readonly maxPerHour: number;
  private readonly maxPerDay: number;
  private readonly maxSeenIds: number;
  private readonly maxTrackedSenders: number;
  private readonly seenIds = new Set<string>();
  private readonly senderTimestamps = new Map<string, number[]>();

  constructor(opts: SalesBotGuardOptions = {}) {
    this.maxPerHour = Math.max(1, opts.maxPerHour ?? SALES_BOT_MAX_PER_HOUR);
    this.maxPerDay = Math.max(1, opts.maxPerDay ?? SALES_BOT_MAX_PER_DAY);
    this.maxSeenIds = Math.max(1, opts.maxSeenIds ?? SALES_BOT_MAX_SEEN_IDS);
    this.maxTrackedSenders = Math.max(1, opts.maxTrackedSenders ?? SALES_BOT_MAX_TRACKED_SENDERS);
  }

  allowAndRecord(providerMessageId: string, senderRef: string, nowMs: number): SalesBotGateResult {
    if (this.seenIds.has(providerMessageId)) {
      return 'duplicate';
    }

    const dayCutoff = nowMs - DAY_MS;
    const hourCutoff = nowMs - HOUR_MS;
    const prev = this.senderTimestamps.get(senderRef);
    const recentDay = prev ? prev.filter((ts) => ts > dayCutoff) : [];
    const recentHourCount = recentDay.filter((ts) => ts > hourCutoff).length;

    if (recentHourCount >= this.maxPerHour || recentDay.length >= this.maxPerDay) {
      this.senderTimestamps.set(senderRef, recentDay);
      this.recordSeen(providerMessageId);
      return 'throttled';
    }

    recentDay.push(nowMs);
    if (this.senderTimestamps.has(senderRef)) {
      this.senderTimestamps.delete(senderRef);
    } else if (this.senderTimestamps.size >= this.maxTrackedSenders) {
      const oldestKey = this.senderTimestamps.keys().next().value;
      if (oldestKey !== undefined) {
        this.senderTimestamps.delete(oldestKey);
      }
    }
    this.senderTimestamps.set(senderRef, recentDay);
    this.recordSeen(providerMessageId);
    return 'ok';
  }

  private recordSeen(id: string): void {
    if (this.seenIds.size >= this.maxSeenIds) {
      const oldest = this.seenIds.values().next().value;
      if (oldest !== undefined) {
        this.seenIds.delete(oldest);
      }
    }
    this.seenIds.add(id);
  }
}
