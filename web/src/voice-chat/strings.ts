// French sentences of "Parler à Said" (plan §3.4 notice, §3.7 screen messages). Kept beside the code like the
// speaker's own sentence (voice/SpeakerButton.tsx); no Arabic catalogue exists for these screens yet.

export const S = {
  label: 'Parler à Said',
  stop: 'Arrêter la conversation',
  connecting: 'Connexion…',
  listening: 'Said vous écoute',
  thinking: 'Said cherche…',
  speaking: 'Said parle',
  ending: 'Fin de la conversation…',
  countdown: (s: number) => `Fin dans ${s} s`,
  weak: 'Connexion faible',
  noticeTitle: 'Parler à Said envoie votre voix à Google',
  noticeAccept: "J'ai compris, parler à Said",
  noticeCancel: 'Annuler',
  settingTitle: 'Parler à Said',
  settingOn: (month: number, day: number) =>
    `Activé. Le bouton micro est sur l'Accueil. Il reste ${month} min ce mois-ci, ${day} min aujourd'hui.`,
  settingOff:
    'Coupé. Réservé au propriétaire et aux administrateurs. Said peut répondre à voix haute avec les chiffres que chacun a le droit de voir, si vous l\'activez.',
  enable: 'Activer Parler à Said',
  enableConfirm: 'Activer',
  disable: 'Couper Parler à Said',
  switchLabel: 'Parler à Said',
  saveError: "Le choix n'a pas été enregistré. Réessayez.",
} as const;

/** Plan §3.4, verbatim: shown in the switch dialog and once per device before the first conversation. */
export const NOTICE_TITLE = 'Parler à Said envoie votre voix à Google.';
export const NOTICE_BODY =
  "Quand vous parlez à Said, votre voix et les chiffres qu'il lit pour vous répondre sont envoyés à Google (service Gemini), en dehors du Maroc, le temps de la conversation. Mosaid n'enregistre ni votre voix ni la conversation. Mosaid garde seulement : qui a parlé, quand, combien de temps, et la liste des chiffres consultés. Said ne fait que lire : il ne peut rien payer, valider ni modifier. Ne parlez pas à Said devant des personnes qui ne doivent pas entendre les chiffres de la société. Vous pouvez couper cette fonction à tout moment dans Réglages.";

export const MIC_REFUSED = 'Autorisez le micro pour parler à Said.';
export const MIC_MISSING = 'Aucun micro trouvé sur cet appareil.';
const CANNOT_TALK = 'Said ne peut pas parler pour le moment. Réessayez.';

/** POST /v1/voice-chat/start refusals (plan §3.7). */
const START: Record<string, string> = {
  voice_chat_off: 'Parler à Said est coupé. Le propriétaire ou un administrateur peut l\'activer dans Réglages, Voix.',
  voice_minutes_reached: 'Minutes de conversation du mois (ou du jour) utilisées.',
  ai_budget_exceeded: 'Budget IA du mois atteint.',
  voice_chat_busy: 'Une conversation avec Said est déjà en cours. Réessayez dans un instant.',
  forbidden_role: 'Seuls le propriétaire et les administrateurs peuvent parler à Said.',
  account_read_only: 'Votre compte est en lecture seule : Parler à Said n\'est pas disponible.',
  account_blocked: 'Votre compte est bloqué : Parler à Said n\'est pas disponible.',
  no_session: 'Votre session a pris fin. Reconnectez-vous.',
  network: 'Pas de connexion. Vérifiez internet et réessayez.',
};

export function startErrorMessage(code: string): string {
  return Object.hasOwn(START, code) ? START[code]! : CANNOT_TALK;
}

/** `end { reason }` from the server, plus `connection_lost` (the socket closed without an end). null = say nothing. */
const END: Record<string, string | null> = {
  user_stop: null,
  cap: 'Durée maximale de la conversation atteinte. Vous pouvez en commencer une autre.',
  idle: 'Conversation arrêtée : personne n\'a parlé pendant 30 secondes.',
  browser_closed: 'La conversation a été coupée.',
  upstream_closed: CANNOT_TALK,
  upstream_goaway: CANNOT_TALK,
  upstream_error: CANNOT_TALK,
  setup_failed: CANNOT_TALK,
  session_invalid: 'Votre session a pris fin. Reconnectez-vous pour parler à Said.',
  shutdown: 'Mosaid redémarre. Réessayez dans un instant.',
  protocol: 'La conversation a été coupée (erreur technique). Réessayez.',
  slow_network: 'Connexion trop lente : la conversation a été arrêtée.',
  voice_chat_off: "Parler à Said vient d'être coupé dans Réglages : la conversation est arrêtée.",
  forbidden_role: 'Seuls le propriétaire et les administrateurs peuvent parler à Said : la conversation est arrêtée.',
  connection_lost: 'La connexion avec Said a été coupée. Réessayez.',
};

export function endReasonMessage(reason: string): string | null {
  return Object.hasOwn(END, reason) ? END[reason]! : CANNOT_TALK;
}
