/** Strip HTML tags from portal-imported notice text so raw markup (e.g. `<b>`, `<br>`) never appears in the UI while preserving mathematical `<` / `>` text. */
export function stripNoticeHtml(text: string): string {
  return text
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|iframe|object|embed)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<\s*\/?\s*(?:br|p|div|li|h[1-6]|ul|ol|tr|td|th)\b[^>]*>/gi, ' ')
    .replace(/<\/?[a-z!?][^>]*>/gi, '')
    .replace(/<[a-z!?/][^>]*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}
