// The rules a new password must pass (0193, plan §4; NIST SP 800-63B-4: length + a blocklist, no
// composition rule, no forced change). Checked by the API on the NFKC form before hashing:
//   too_short / too_long : fewer than 12 or more than 128 characters (code points);
//   temporary            : the access sheet's own password (checked by the route against its hash);
//   common               : a well-known password, also with digits / symbols around it
//                          ("motdepasse2024!") — a short built-in list, no downloaded file (Ali's default);
//   personal             : built on the person's name, phone, e-mail local part, the company name or
//                          "mosaid": once those are taken out, fewer than 8 letters / digits are left;
//   repeated             : one character, or a group of up to 3, repeated ("aaaaaaaaaaaa", "abcabcabcabc");
//   sequence             : one run up or down ("123456789012", "abcdefghijkl", "987654321098") or a
//                          keyboard row ("azertyuiopqs", "qwertyuiop12").
import { PASSWORD_MAX, PASSWORD_MIN, type PASSWORD_PROBLEMS } from '@erp/contract';

export type PasswordProblemCode = (typeof PASSWORD_PROBLEMS)[number];

/** Compared on the letters and digits only, lower case, accents removed. */
export const COMMON_PASSWORDS: ReadonlySet<string> = new Set([
  'password', 'passw0rd', 'motdepasse', 'motdepass', 'mdp', 'azerty', 'azertyuiop', 'qwerty', 'qwertyuiop', 'qwertz',
  'letmein', 'welcome', 'bienvenue', 'bonjour', 'bonsoir', 'salut', 'admin', 'administrator', 'administrateur', 'root',
  'user', 'utilisateur', 'login', 'connexion', 'secret', 'secure', 'securite', 'changeme', 'default', 'test', 'testtest',
  'iloveyou', 'jetaime', 'monamour', 'soleil', 'princesse', 'princess', 'dragon', 'monkey', 'football', 'baseball',
  'starwars', 'superman', 'batman', 'master', 'shadow', 'sunshine', 'freedom', 'whatever', 'trustno1', 'abc123',
  'maroc', 'morocco', 'marocain', 'casablanca', 'casa', 'rabat', 'marrakech', 'marrakesh', 'tanger', 'fes', 'fez',
  'agadir', 'meknes', 'oujda', 'tetouan', 'raja', 'wydad', 'wac', 'rca', 'atlas', 'sahara', 'allah', 'bismillah',
  'mohammed', 'mohamed', 'muhammad', 'ahmed', 'fatima', 'youssef', 'hassan', 'khadija', 'salam', 'salamalaikum',
  'inchallah', 'hamdoulah', 'alhamdulillah', 'mashallah', 'habibi', 'zwin', 'mzyan', 'entreprise', 'societe', 'company',
  'atelier', 'usine', 'magasin', 'chantier', 'bureau', 'compta', 'comptabilite', 'facture', 'stock', 'erp', 'odoo',
  'sage', 'mosaid', 'mosaidma', 'motdepassemosaid', 'nouveaumotdepasse', 'newpassword', 'password1', 'motdepasse1',
  'azerty123', 'qwerty123', 'admin123', 'root123', 'user123', 'test123', 'pass', 'passe', 'pass123', 'p4ssw0rd',
]);

const KEYBOARD_ROWS = ['azertyuiop', 'qsdfghjklm', 'wxcvbn', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm', '1234567890'];

/** Letters and digits only, lower case, accents removed (é -> e). */
export function alnum(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

function isRun(s: string): boolean {
  if (s.length < 2) return false;
  const digits = /^[0-9]+$/.test(s);
  const letters = /^[a-z]+$/.test(s);
  if (!digits && !letters) return false;
  for (const dir of [1, -1]) {
    let ok = true;
    for (let i = 1; i < s.length && ok; i++) {
      const a = s.charCodeAt(i - 1);
      const b = s.charCodeAt(i);
      ok = digits ? (b - 48 - (a - 48) - dir + 20) % 10 === 0 : b - a === dir;
    }
    if (ok) return true;
  }
  return false;
}

function isKeyboardWalk(s: string): boolean {
  if (s.length < 6) return false;
  return KEYBOARD_ROWS.some((row) => {
    const twice = row + row;
    const back = [...twice].reverse().join('');
    // The whole string runs along one row (both ways), possibly wrapping once, plus up to 2 trailing digits.
    const core = s.replace(/[0-9]{1,2}$/, '');
    return core.length >= 6 && (twice.includes(core) || back.includes(core));
  });
}

export interface PasswordPeople {
  /** The person's display name. */
  name?: string | null;
  /** E.164 phone (+2126...). */
  phone?: string | null;
  email?: string | null;
  company?: string | null;
}

/** Tokens that make a password "personal" (3 characters or more, letters / digits only). */
function personalTokens(p: PasswordPeople): string[] {
  const out = new Set<string>(['mosaid']);
  for (const s of [p.name, p.company]) {
    if (!s) continue;
    for (const part of s.split(/[\s'’.,_-]+/)) {
      const a = alnum(part);
      if (a.length >= 3) out.add(a);
    }
    const whole = alnum(s);
    if (whole.length >= 3) out.add(whole);
  }
  if (p.phone) {
    const d = p.phone.replace(/[^0-9]/g, '');
    if (d.length >= 6) {
      out.add(d);
      out.add(d.slice(-9)); // without the country code
      out.add(`0${d.slice(-9)}`); // as typed in Morocco
      out.add(d.slice(-6));
    }
  }
  if (p.email) {
    const local = alnum(p.email.split('@')[0] ?? '');
    if (local.length >= 3) out.add(local);
  }
  return [...out].sort((a, b) => b.length - a.length);
}

/** The first rule broken by an (NFKC-normalised) password, or null. The temporary check is the route's. */
export function passwordProblem(password: string, people: PasswordPeople = {}): PasswordProblemCode | null {
  const n = [...password].length;
  if (n < PASSWORD_MIN) return 'too_short';
  if (n > PASSWORD_MAX) return 'too_long';
  const a = alnum(password);
  // repeated: one unit of 1-3 characters, repeated (on the whole text, and on its letters / digits).
  for (const s of [password.toLowerCase(), a]) {
    if (s.length > 0 && /^(.{1,3})\1+$/su.test(s)) return 'repeated';
  }
  if (isRun(a) || isKeyboardWalk(a)) return 'sequence';
  // common: the text itself, or with digits / symbols around a common word.
  const core = a.replace(/^[0-9]+|[0-9]+$/g, '');
  if (COMMON_PASSWORDS.has(a) || COMMON_PASSWORDS.has(core)) return 'common';
  // personal: take every token out; fewer than 8 characters left -> built on them.
  let rest = a;
  for (const tk of personalTokens(people)) rest = rest.split(tk).join('');
  if (rest !== a && rest.length < 8) return 'personal';
  if (rest.length > 0 && rest !== a && (isRun(rest) || COMMON_PASSWORDS.has(rest))) return 'personal';
  return null;
}
