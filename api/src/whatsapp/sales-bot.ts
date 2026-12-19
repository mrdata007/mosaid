// Mosaid WhatsApp sales qualification bot (replaces n8n workflow "Mosaid 05" — file kept in git until switchover).
// Only invoked for UNLINKED phone numbers inside Meta's 24-hour customer service window,
// using free-form text replies (NOT paid templates). Never logs phone numbers or message bodies.

export const SALES_BOT_WINDOW_SECONDS = 86_400; // 24 hours
export const SALES_BOT_MAX_PER_HOUR = 10;
export const SALES_BOT_MAX_SEEN_IDS = 10_000;
export const SALES_BOT_MAX_TRACKED_SENDERS = 10_000;
const HOUR_MS = 3_600_000;
const NUMERIC_TS_RE = /^[0-9]{1,15}$/;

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
} as const;

function accentFold(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/** Matches numeric choices 1-4 or accent-insensitive sector keywords; otherwise returns the menu. */
export function buildSalesBotReply(rawText: string): string {
  const trimmed = rawText.trim();
  const norm = accentFold(trimmed);

  if (trimmed === '1' || norm.includes('btp') || norm.includes('chantier')) {
    return SALES_BOT_REPLIES.btp;
  }
  if (trimmed === '2' || norm.includes('atelier') || norm.includes('menuis') || norm.includes('metall')) {
    return SALES_BOT_REPLIES.atelier;
  }
  if (trimmed === '3' || norm.includes('negoce') || norm.includes('stock') || norm.includes('quinc')) {
    return SALES_BOT_REPLIES.negoce;
  }
  if (trimmed === '4' || norm.includes('marche') || norm.includes('public')) {
    return SALES_BOT_REPLIES.marches;
  }
  return SALES_BOT_REPLIES.menu;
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
  maxSeenIds?: number;
  maxTrackedSenders?: number;
}

/**
 * Bounded in-memory deduplication (by provider_message_id) and per-HMAC-sender sliding-window throttle.
 * Stores NO phone numbers, NO message bodies, and NO secrets.
 */
export class SalesBotGuard {
  private readonly maxPerHour: number;
  private readonly maxSeenIds: number;
  private readonly maxTrackedSenders: number;
  private readonly seenIds = new Set<string>();
  private readonly senderTimestamps = new Map<string, number[]>();

  constructor(opts: SalesBotGuardOptions = {}) {
    this.maxPerHour = Math.max(1, opts.maxPerHour ?? SALES_BOT_MAX_PER_HOUR);
    this.maxSeenIds = Math.max(1, opts.maxSeenIds ?? SALES_BOT_MAX_SEEN_IDS);
    this.maxTrackedSenders = Math.max(1, opts.maxTrackedSenders ?? SALES_BOT_MAX_TRACKED_SENDERS);
  }

  allowAndRecord(providerMessageId: string, senderRef: string, nowMs: number): SalesBotGateResult {
    if (this.seenIds.has(providerMessageId)) {
      return 'duplicate';
    }

    const cutoff = nowMs - HOUR_MS;
    const prev = this.senderTimestamps.get(senderRef);
    const recent = prev ? prev.filter((ts) => ts > cutoff) : [];

    if (recent.length >= this.maxPerHour) {
      this.senderTimestamps.set(senderRef, recent);
      this.recordSeen(providerMessageId);
      return 'throttled';
    }

    recent.push(nowMs);
    if (this.senderTimestamps.has(senderRef)) {
      this.senderTimestamps.delete(senderRef);
    } else if (this.senderTimestamps.size >= this.maxTrackedSenders) {
      const oldestKey = this.senderTimestamps.keys().next().value;
      if (oldestKey !== undefined) {
        this.senderTimestamps.delete(oldestKey);
      }
    }
    this.senderTimestamps.set(senderRef, recent);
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
