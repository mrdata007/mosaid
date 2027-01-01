# « Tout activer en une fois »: the owner's setup

Boss, 2027-01-01: "create clickable workflow where the owner basically turns on everything that needs to be turnt on"; choice: "Build it". An exception to the "fixes only" rule. Web only: no migration, no new op.

Code: `web/src/onboarding/setup/` (`features.ts` = what is offered, `SetupPage.tsx`, `SetupCard.tsx`, `useSetupFacts.ts`). Address: `/premiers-pas/activer`.

## The five screens

1. **Métier**: the trade tiles of Premiers pas.
2. **Questions**: internet cuts, chat in the office, photos of bills. Only those this server offers.
3. **Activer**: what suits the company, ticked. One button turns it on.
4. **Accord**: what opens Mosaid to the outside, one yes each.
5. **Prêt**: what is on, and what is left to do (the open steps of Premiers pas, install, alerts).

Ways in: the owner's first sign-in, a card on Accueil (when Premiers pas is finished or hidden, and something is still off), Premiers pas, Paramètres > Société.

| Line | Switch | Shown |
|---|---|---|
| Alertes et lettre de la semaine | `company.enable_finance_agent` (PIN) | if the server offers it |
| Trésorerie à venir | `company.set_cash_forecast` | Atelier: "Disponible avec Pro" |
| Travail sans internet | `company.set_install_app` | if answered yes |
| Messages entre collègues | `company.set_team_chat` | if answered yes |
| Chantiers, Pointage et Marchés | `company.set_construction_pack` | building trades |
| Masquer Chantiers… | the same, off | other trades, never ticked, never on the Marchés plan |
| Photos (own yes) | `company.set_capture` | if answered yes |
| Mosaid IA written, spoken (own yes, full notice) | `company.enable_text_chat`, `company.enable_voice_chat` | if the server offers it |
| Espace client, liens (own yes) | `company.set_customer_portal` (PIN), `company.set_inbox_public` | plan, server |

## Principles

1. **Nothing outside without its own yes.** Anything that sends data to Google, or lets an outsider in, is in `CONSENTS`, never in the one button. Photos are there for that reason: Mosaid IA reads them.
2. **It only turns existing switches**, with the owner's own rights. The server still refuses everyone else and still asks the PIN.
3. **The server says what is on.** Nothing is remembered in the page: leaving and coming back shows the truth.
4. **One failure stops nothing else.** Its line says so and has « Réessayer »; each switch may be sent twice without harm.
5. **Automatic e-mails and Claude / ChatGPT are links**, not buttons: each has texts or settings to read first. Payroll is not mentioned until the accountant has signed the rates.

## Threats

- *An owner taps without reading*: consents are never ticked; the assistant's full notice opens first.
- *Somebody else opens the address*: the page refuses, and so does every op (`forbidden_role`).
- *A building app hidden by mistake*: offered only to trades that surely do not build, unticked, and nothing is deleted.

## Adding a feature

Put it in `SAFE` or `CONSENTS` (`features.ts`) with its switch in `RUN`, its state in `useSetupFacts.ts`, its texts in `onboarding.json` (FR and AR). In doubt, `CONSENTS`.

Limit: « hidden » on Accueil is kept per browser, so the card can come back on another device while something is still off.
