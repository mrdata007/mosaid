// Only a personal reminder for the current opportunity. No customer outreach,
// free text, inferred deadline or assignee supplied by the model.
const reminder = /^(?:rappelle-moi de suivre cette opportunit[ée] le|(?:cr[ée]e|ajoute) un rappel pour moi sur cette opportunit[ée] le|ذكّ?رني بمتابعة هذه الفرصة (?:بتاريخ|يوم)|فكّ?رني نتابع هاد الفرصة (?:نهار|بتاريخ)) ([0-9]{4}-[0-9]{2}-[0-9]{2})[.!]?$/iu;
const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Casablanca' });

export function reminderDate(raw: string) {
  if (raw.length > 180 || /[\p{C}\p{Zl}\p{Zp}]/u.test(raw)) return null;
  const date = reminder.exec(raw.trim().normalize('NFC'))?.[1];
  if (!date) return null;
  const parsed = new Date(date + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : null;
}

export function validReminderDate(date: string, now: Date) {
  const today = day.format(now);
  const limit = new Date(today + 'T00:00:00Z');
  const month = limit.getUTCMonth();
  limit.setUTCFullYear(limit.getUTCFullYear() + 5);
  if (limit.getUTCMonth() !== month) limit.setUTCDate(0);
  return date >= today && date <= limit.toISOString().slice(0, 10);
}
