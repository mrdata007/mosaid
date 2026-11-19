// French output for the assistants (MCP plan §3.2 "Outputs"): DH amounts, JJ/MM/AAAA dates, free
// text cut at 300 characters per field, one answer cut at 40 000 characters. Text from records is
// data: it is quoted as it is, never read by the server to decide anything.

export const FIELD_MAX = 300;
export const ANSWER_MAX = 40_000;

/** One free-text field: control characters removed, cut at 300 characters. */
export function field(v: unknown): string {
  if (v === null || v === undefined) return '';
  const s = String(v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return s.length > FIELD_MAX ? `${s.slice(0, FIELD_MAX - 1)}…` : s;
}

/** 1240000 centimes -> "12 400,00 DH". */
export function dh(centimes: number): string {
  const neg = centimes < 0;
  const abs = Math.abs(Math.trunc(centimes));
  const whole = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const cents = String(abs % 100).padStart(2, '0');
  return `${neg ? '-' : ''}${whole},${cents} DH`;
}

/** '2026-11-18' or an ISO timestamp -> '18/11/2026'. */
export function date(v: string | null | undefined): string {
  if (!v) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}

/** Cuts an answer at 40 000 characters with a pointer to the next page. */
export function capAnswer(text: string, nextPage?: number): string {
  if (text.length <= ANSWER_MAX) return text;
  const tail = nextPage ? `\n… (réponse coupée ; suite : page ${nextPage})` : '\n… (réponse coupée)';
  return text.slice(0, ANSWER_MAX - tail.length) + tail;
}

/** The plain French sentence for an error code (never an internal message). */
export function errorSentence(code: string): string {
  switch (code) {
    case 'forbidden_role':
    case 'not_member':
      return 'Votre rôle dans Mosaid ne permet pas de voir ces données.';
    case 'no_session':
      return "La connexion à Mosaid n'est plus valable. Reconnectez l'assistant depuis Mosaid.";
    case 'pin_required':
      return 'Cette action se fait dans Mosaid, avec le PIN.';
    case 'account_blocked':
      return "Le compte Mosaid de la société est bloqué. Seul le patron peut le rouvrir dans Mosaid.";
    case 'account_read_only':
      return 'Le compte Mosaid de la société est en lecture seule.';
    case 'rate_limited':
      return 'Trop de demandes. Réessayez dans une minute.';
    case 'not_found':
      return 'Introuvable dans Mosaid.';
    case 'invalid_input':
      return 'Demande mal formée.';
    case 'audit_failed':
      return "Mosaid n'a pas pu enregistrer la demande dans son journal : rien n'est renvoyé. Réessayez plus tard.";
    default:
      return "Mosaid n'a pas pu répondre. Réessayez plus tard.";
  }
}
