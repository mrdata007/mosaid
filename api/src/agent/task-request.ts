// The quoted title is a literal value. It cannot assign a person or set a deadline.
const form = /^(?:(?:cr[ée]e|ajoute) (?:une|la) t[âa]che "([^"]+)" (?:dans|pour) ce projet|(?:أنشئ|أضف) مهمة "([^"]+)" (?:في|لهذا) (?:هذا المشروع|المشروع)|(?:زيد|صاوب)(?: ليا)? مهمة "([^"]+)" فهاد المشروع)[.!]?$/iu;

export function projectTaskTitle(raw: string) {
  if (raw.length > 280 || /[\p{C}\p{Zl}\p{Zp}]|(?![0-9])\p{Nd}/u.test(raw)) return null;
  const match = form.exec(raw.trim().normalize('NFC'));
  const title = match?.[1] ?? match?.[2] ?? match?.[3];
  if (!title || title !== title.trim() || title.length > 120 || !/^\p{L}[\p{L}\p{M}0-9 ’'()-]*$/u.test(title)) return null;
  return title;
}
