/** Pure draft shared with the owner review. No customer, company or address is needed. */
export function reminderText(cents: bigint, due: string, lang: 'ar' | 'fr') {
  const amount = String(cents / 100n) + ',' + String(cents % 100n).padStart(2, '0');
  return lang === 'ar'
    ? `مرحبًا، حسب سجلاتنا، بقي مبلغ ${amount} درهم مستحقًا منذ ${due}. هل يمكنكم تأكيد تاريخ الأداء؟ شكرًا لكم.`
    : `Bonjour, sauf erreur de notre part, il reste ${amount} DH à régler depuis le ${due}. Pourriez-vous confirmer la date du règlement ? Merci.`;
}
