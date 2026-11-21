# READY — Arabic Texts (PART B: Automatic E-mails + Auth E-mails + In-App Knowledge)

Branch: `gemini/arabic-texts` (cut from `origin/main` @ `a6d20d7`)
Glossary: Moroccan Business MSA (Western digits `0-9`, Casablanca time, `درهم` / `DH`, acronyms `ICE`, `RC`, `IF`, `CNSS`, `RIB`, `PIN`, `TVA`, `HT`, `TTC` preserved).

---

## 1. Automatic E-mails & Auth Code E-mails (`api/src/mail/`, `api/src/auth/`, `api/src/public/`)

### Coverage Counts (FR vs AR)

| Category | Template / Route | FR | AR | Default |
| --- | --- | ---: | ---: | --- |
| Automatic e-mails (`api/src/mail/templates.ts`) | `renderC1` (payment reminders: levels 1, 2, 3) | 3 | 3 | `'fr'` |
| Automatic e-mails (`api/src/mail/templates.ts`) | `renderC2` (quote follow-ups: `d7`, `exp`) | 2 | 2 | `'fr'` |
| Automatic e-mails (`api/src/mail/templates.ts`) | `renderC3` (monthly customer statement) | 1 | 1 | `'fr'` |
| Automatic e-mails (`api/src/mail/templates.ts`) | `renderI1` (owner daily summary + 6 kind labels) | 1 | 1 | `'fr'` |
| Automatic e-mails (`api/src/mail/templates.ts`) | `renderM1` (Marchés publics new notices & alerts) | 1 | 1 | `'fr'` |
| Automatic e-mails (`api/src/mail/templates.ts`) | `renderM2` (Marchés publics weekly deadlines) | 1 | 1 | `'fr'` |
| Auth code e-mails (`api/src/auth/recovery-http.ts`) | Owner recovery (`purpose: 'recovery'`) | 1 | 1 | `'fr'` |
| Auth code e-mails (`api/src/auth/recovery-http.ts`) | Email verification (`purpose: 'email_verify'`) | 1 | 1 | `'fr'` |
| Auth code e-mails (`api/src/auth/recovery-http.ts`) | Password reset (`purpose: 'password_reset'`) | 1 | 1 | `'fr'` |
| Unsubscribe HTML page (`api/src/public/mail-unsubscribe.ts`) | GET confirm / POST done / 400 / 503 (`dir="rtl"`) | 1 | 1 | `'fr'` |
| **Total** | **All e-mail templates & variants** | **13** | **13** | **`'fr'`** |

Formatting helpers localized in `api/src/mail/templates.ts`:
- `formatMad(centimes, lang?)`: `'1 234,50 MAD'` (`'fr'`) vs `'1 234,50 درهم'` (`'ar'`), Western digits `0-9`.
- `formatMonth(month, lang?)`: all 12 Moroccan Gregorian months (`يناير` … `يوليوز`, `غشت`, `شتنبر`, `أكتوبر`, `نونبر`, `دجنبر`) with Western year digits.
- `formatDay(iso)`: `DD/MM/YYYY` with Western digits in both languages.
- `Solde antérieur` invoice fallback localized to `رصيد سابق` when `lang === 'ar'`.

### How `lang` Is Wired (No DB Migrations)

- **Template builders (`api/src/mail/templates.ts`)**: every `render*` input accepts optional `lang?: 'fr' | 'ar'`, defaulting to `'fr'` when omitted.
- **Notification runner (`api/src/mail/run.ts`)**:
  - `RunDeps` accepts optional `defaultLang?: 'fr' | 'ar'` (default `'fr'`).
  - Each recipient row checks `row.preferred_language ?? row.language`, falling back to `deps.defaultLang ?? 'fr'`.
  - When `lang === 'ar'`, `&lang=ar` is appended to the unsubscribe link so the recipient lands on the RTL Arabic unsubscribe page.
  - **Note on DB persistence (no migrations in this branch):** `customers.preferred_language` already exists in the schema (`0201_customer_mail.sql`), but `app.mail_c1_due`, `app.mail_c2_due`, `app.mail_c3_due`, `app.mail_members`, and `app.mail_owners` do not currently return a language column, and server-side persistence of a user's `ui.lang` preference is not yet a DB column. Once a future migration returns `preferred_language` / `language` from those SQL functions, `run.ts` will pick it up automatically without further API changes.
- **Auth code routes (`api/src/auth/recovery.ts`, `api/src/auth/account-routes.ts`, `api/src/auth/recovery-http.ts`)**:
  - `RecoveryMessage` accepts optional `lang?: 'fr' | 'ar'` and `purpose?: 'recovery' | 'email_verify' | 'password_reset'`.
  - `/v1/web/recovery/start`, `/v1/web/recovery/email/start`, and `/v1/web/password/reset/start` resolve `lang` from the request's `Accept-Language` header via `requestMailLang(req)` (`ar` / `ar-*` -> `'ar'`, otherwise `'fr'`).
- **Public unsubscribe page (`api/src/public/mail-unsubscribe.ts`)**:
  - Resolves `lang` from `?lang=ar` (or form field `lang=ar` on POST), then `Accept-Language: ar*`, defaulting to `'fr'`.

---

## 2. In-App Help / Knowledge Packs (`knowledge/`)

Added strict companion Arabic packs (`knowledge/commun/pack.ar.yaml`, `knowledge/btp/pack.ar.yaml`), strict Zod schemas (`packArSchema` in `knowledge/src/schema.ts`), and loaders (`loadPackAr`, `loadPacksArFor` in `knowledge/src/load.ts`). Keeping `pack.yaml` untouched preserves 100% compatibility with existing `straykey`, `version`, and AI read-prompt tests.

### Coverage Counts (FR vs AR)

| Pack | Glossary Terms (FR / AR) | Doc Types (FR / AR) | Doc Fields (FR / AR) | Doc Checks (FR / AR) | Rules (FR / AR) | Owner Questions (FR / AR) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `commun` (`1.2.1`) | 44 / 44 | 1 / 1 | 9 / 9 | 0 / 0 | 13 / 13 | 0 / 0 |
| `btp` (`1.1.0`) | 59 / 59 | 8 / 8 | 76 / 76 | 2 / 2 | 33 / 33 | 9 / 9 |
| **Total** | **103 / 103** | **9 / 9** | **85 / 85** | **2 / 2** | **46 / 46** | **9 / 9** |

---

## 3. Verification & Test Results

- `npx --prefix knowledge tsc --noEmit -p knowledge/tsconfig.json`: **PASS (0 errors)**
- `npm --prefix knowledge test`: **PASS — 8 test files, 80/80 tests** (including `knowledge/test/arabic-parity.test.ts`: **13/13 tests**)
- `npx --prefix api vitest run --hookTimeout=60000 api/test/mail*.test.ts api/test/lockout-recovery.test.ts api/test/recovery-http.test.ts api/test/email-and-reset.test.ts`: **PASS — 11 test files, 115/115 tests** (including `api/test/mail-arabic.test.ts`: **13/13 tests**)
- `npm --prefix api run typecheck`: 0 errors in any touched file (1 pre-existing error on `origin/main` in `api/src/executor.ts:279` unrelated to this branch)
- `npm --prefix web run typecheck && npm --prefix web run lint`: **PASS (0 warnings, 0 errors)**

---

## 4. What Remains in French (and Why)

1. **AI document-reading prompts (`knowledge/src/prompt.ts`)**: kept in English/French as-is because they are internal LLM extraction prompts against Moroccan French/bilingual PDFs, not user-facing help text.
2. **DB-driven recipient language selection in `send-notifications`**: `app.mail_c1_due`, `app.mail_c2_due`, `app.mail_c3_due`, `app.mail_members`, and `app.mail_owners` do not yet return `preferred_language` / user `ui.lang` (no DB migrations allowed in this branch). Until a follow-up migration exposes those columns, `runNotifications` defaults to `'fr'` (or `deps.defaultLang` if explicitly passed).
3. **`knowledge/btp/README.md`**: internal contributor checklist referencing rule IDs; left in French as developer documentation.
