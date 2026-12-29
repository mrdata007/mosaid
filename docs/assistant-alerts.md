# Alerts of the assistant on the phone

Boss, 2026-12-29: "can we make the assistant notify businesses", "or alert companies that have marchés publics about new opportunities or reminders"; choice: "Marchés and daily business together". An exception to the "fixes only" rule.

Code: migration 1634, `contract/src/ops/assistant-alerts.ts`, `api/src/registry/assistant-alerts.ts`, `api/src/assistant-alerts/`, `web/src/assistant/{phone-alerts.ts,PhoneAlerts.tsx,Today.tsx}`, `web/src/shell/PhoneBox.tsx`, `web/public/alerts-sw.js` (shared with Messages).

## What is said, and when (Casablanca time)

| Alert | When | What | Who |
|---|---|---|---|
| Morning | 08:00 to 11:59, not on Sunday | customers late with a payment, products to order, company papers expired or expiring within 30 days | each part needs its own right (below) |
| Deadlines | 08:00 to 11:59 | followed tenders due in exactly 7 or 2 days | `tenders.view`, Marchés plan, construction pack on |
| New tenders | 12:15 to 17:59, after the morning collection | new recommended notices, or new matches of the person's saved searches | same |

- Each at most once a day per person. Nothing to say, no alert.
- The morning alert rings only when something is new or got worse since the last look, or on Monday. A list that never changes does not ring every day.
- Late payments: `sales.view` and `payments.view`. Papers: `drive.view`. Low stock: `stock.view_movements` and a right to order or correct (`purchases.draft`, `purchases.manage`, `stock.post` or `catalog.edit`); who only reads the stock is not disturbed.

## Principles

1. **Asked on a tap**, in Mon profil > Alertes sur cet appareil. Two switches, for this person, this company, this phone. In the profile and not in Paramètres, because most members cannot open Paramètres.
2. **Numbers only.** No customer, product, tender or amount on a locked screen.
3. **As the person.** The figures are read under `app_user` with the person and the company set as in a session: every right and row policy applies.
4. **It informs, nothing else.** It never writes to a customer and changes no record. No AI model, so no cost.
5. **One tap, the right place.** Morning: the assistant with « À voir aujourd'hui ». One tender: that tender. Several: the list. The phone holds the addresses; the alert only names one of them.
6. **An alert is only an alert.** The day is taken before the sending: a restart in between loses that alert, it never rings twice.
7. **No new secret.** Same signing key as Messages, derived from `FILES_MASTER_KEY`.

## Threats

| Threat | Answer | Test |
|---|---|---|
| Someone is told a figure their screens refuse | read as the person, part by part | `api/test/assistant-alerts.test.ts` |
| Company A's figures reach company B | the phone belongs to one person and one company; the title names the company | same |
| Somebody reads a phone left on a table | numbers only | same |
| The next person on the phone gets the alerts | signing out, or in, ends them in the phone; the address moves to the new person | same, `web/src/assistant/__tests__/phone-alerts.test.tsx` |
| Somebody left, a phone was revoked, an account is closed or unpaid | silent | `api/test/assistant-alerts.test.ts` |
| An address that points at our own network | only the known alert services are accepted | same |
| An alert opens a foreign page | a fixed list of addresses in `alerts-sw.js`, checked again by the page | `phone-alerts.test.tsx` |
| Two servers ring twice | the day is claimed in the database | `api/test/assistant-alerts.test.ts` |
| The web calls the server's own functions | granted to `app_auth` only (schema `auth`) | same |
| The logs name people | codes and counts only | same |
| Everything together, in a real browser | | `web/e2e/real-api/assistant-alerts.spec.ts` |

## Known limits

- **Never tried on a real phone.** The alert services of Google and Apple are simulated in the tests. Try one iPhone and one Android before counting on it.
- iPhone: iOS 16.4 or later, and MOSAID added to the home screen. The app says so.
- A server down all morning loses that morning's alert.
- Changing `FILES_MASTER_KEY` ends the alerts of a phone until its person opens MOSAID again.
- The hours are the same for everybody.
