# READY F1 — Business email in each recipient’s language

| Branch | Reviewed implementation | Based on main | Migrations |
| --- | --- | --- | --- |
| `codex/f1-arabic-emails` | `41d09e14` | `2e1c1749` | 0450_mail_recipient_language.sql |

## What changed

The mailer reads the language on each recipient row for invoice reminders, quote follow-ups, customer statements, tender digests, tender deadlines and owner summaries. French is the fallback. The language switch calls `POST /v1/web/account/language` to save the signed-in user’s preference. Existing accounts use French until a preference is saved. The screen can still switch language while offline.

## Verification

Updated `api/test/mail-run.test.ts` exercises Arabic, French and the fallback across all six jobs. Updated `db/test/mail-customer-functions.test.ts` checks the SQL row shapes and mailer-only grants. Changes to `api/test/email-and-reset.test.ts` and `web/src/i18n/arabic.test.tsx` cover saving the preference, offline use and failure feedback. Full runs used synthetic data and a disposable local PostgreSQL 16.16 server. Counts below show the original run and total tests collected.

| Engine | Contract | Database | API |
| --- | --- | --- | --- |
| PGlite | 228 passed / 228 | 2060 passed, 40 skipped / 2100 | 2 failed, 1851 passed, 11 skipped / 1864 |
| PostgreSQL 16.16 | 228 passed / 228 | 2099 passed, 1 skipped / 2100 | 2 failed, 1860 passed, 2 skipped / 1864 |

Web Vitest ran once on this branch independently of the database engine and reported 4 failed, 1972 passed, 1 skipped / 1977. Contract, database, API and web typechecks passed, along with web lint.

On PG16, upgrading a database that already had main’s migrations through 0507 produced the same six affected function definitions, owners and grants as applying all migrations from empty. Applying the migrations again did no work.

The mail and account-route files passed all 32 tests on each engine. The production web build passed at 206.0 KiB gzip on first load against the 250 KiB budget. The two API and four web failures were the known Casablanca date fixtures. The lead has since merged their corrections into main at 580692c1.

## Astra’s review

SHIP for the lead’s independent review. Astra checked the six delivery paths against their existing recipient and financial visibility rules, including the construction-pack guard from 0406. The recreated recipient functions remain restricted to the mailer role. No recipient address or personal data was added to logs.

## Risk and open items

All six Arabic mail templates already existed. The only new Arabic user-facing sentence for native review is **تعذر حفظ لغة رسائل البريد الإلكتروني.** The French source is “Impossible d’enregistrer la langue des e-mails.”
