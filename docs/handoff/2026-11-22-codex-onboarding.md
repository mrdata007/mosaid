# Mosaid: first-day onboarding + first-login welcome animation (Codex: Astra 6.2 plans and reviews, Sol 6.2 builds)

**Repo:** GitHub `mrdata007/mosaid` (private). Base: the latest `main` (fetch first).
**Lead:** a Claude session on Ali's computer. It approves the plan, reviews independently, merges and deploys. **You never merge or push `main`, and you never deploy.**
**Rules:** the "Rules" section of `docs/handoff/2026-11-22-codex-sage-rest.md` holds, and wins over this file. Read `CLAUDE.md` first.
**Migrations:** 0530–0539 only.

---

## What Ali wants

1. **A welcome animation the first time any user connects.** Every person, not only the owner, sees a short, warm, branded welcome the very first time they sign in to Mosaid.
2. **A first-day guide for a new company,** so the owner knows what to do on day one without calling us.

Today, a new owner lands on an empty Accueil with nothing to guide them. The staff side already exists: the admin dashboard creates the company and its seats, sends access sheets, converts demo requests, and lists owners who never activated (`0209_staff_onboarding.sql`, `web/src/admin/companies/`). Excel imports also exist. **Reuse them; don't rebuild them.**

---

## Part 1: first-login welcome animation

### When it plays

It plays **once per person, ever**, at their first successful sign-in (any method: password, face, PIN). It never plays again, on any device. Store "welcomed" on the server per user, for example `users.welcomed_at`, set through an idempotent `*_once` op. Don't use browser storage.

### What it shows

- About **4–6 seconds**: the Mosaid logo / mascot (`web/src/mosaid/Mascot.tsx`, `design/mascot/`) and "Bienvenue, {prénom}" (Arabic: «مرحباً، {الاسم}»).
- Then one line saying what they can do. The line depends on the role. For example:
  - owner: "Votre entreprise en un coup d'œil";
  - workshop: "Vos tâches du jour".
- It ends on their normal start page. For an owner whose company is new, it ends on the first-day guide (Part 2).

### Rules

- **A "Passer" (skip) button** is visible from the first frame. Escape skips too.
- **Respect `prefers-reduced-motion`:** show a still welcome card with one button, no movement.
- **Light:** it must not add to the 250 kB first-load budget. Lazy-load it only when needed. Prefer CSS / SVG animation (no video file, no new npm package without the lead's OK), and keep any asset small.
- **No sound by default.**
- It mustn't block or slow sign-in. If it fails to load, go straight to the app.
- **French and Arabic, including right-to-left.** Readable by people who read little: big text, icons.
- The look matches the redesign (indigo, gradients). Keep it tasteful: one smooth moment, not a light show.

---

## Part 2: first-day guide (company setup)

### Who sees it

The **owner** and users with `users.manage` of a company that hasn't finished setup.

### Where it appears

A **"Premiers pas"** card at the top of Accueil showing "3 sur 5 étapes faites", plus a full guide screen it opens. The card disappears for good once all steps are done or the owner presses "Masquer". It can be reopened from Paramètres.

### Steps

Each step opens the existing screen. Don't build new screens unless one is missing.

1. **Votre société:** ICE, IF, RC, address, phone, logo, VAT regime. These are needed on every invoice.
   - The step is done when the invoice-required fields are filled.
   - Check which fields exist today; add any that are missing.
2. **Vos données:** import customers, suppliers and products from Excel, using the existing import. Done when at least one of the three has records. It can be marked "plus tard".
3. **Votre équipe:** invite people with a role (sales, workshop, finance), using the existing people / access-sheet flow. Done when at least one other person exists. It can be "plus tard".
4. **Premier devis ou première facture:** opens a new quote, with short Mosaid IA hints. Done when one exists.
5. **Votre téléphone:** set up face or PIN sign-in on this device, using the existing enrolment. Done when the owner has a device.

### Rules

- **Progress comes from real data, never ticked by hand,** except "plus tard" and "masquer". Store only the hide / later flags.
- **Same rights as today:** a step whose screen the user can't open is hidden.
- **No PIN** on any of it.
- **Plan gate:** viewing the guide and its flags are allowed on a locked plan; the business writes behind each step follow the normal gate.
- **Mosaid IA:** a short line of help per step (text; voice only if voice is already on for that company). Mosaid IA never shows money it shouldn't.

---

## Order of work

**P. Astra writes the plan:** `docs/superpowers/plans/2026-11-2x-onboarding.md` on `codex/onboarding-plan`. It covers:
- the data;
- the ops;
- the animation approach, with the size cost;
- the screens and states (first login, skip, reduced motion, RTL, phone, owner vs staff);
- the tests.

Push it and **stop for the lead's OK.**

**B. Sol builds** on `codex/onboarding`, cut from main **after the lead merges the redesign fixes** (the lead will say when; they touch Accueil). Server and web are on one branch, since this is small.

---

## Tests and done when

- **Animation:**
  - It shows on first sign-in, then never again: a second device and a second sign-in don't show it, proved by an API test and Playwright.
  - Skip works.
  - Reduced motion shows the still card.
  - The first-load budget is unchanged (report the bundle numbers).
- **Guide:**
  - Each step's done-rule is tested against real data.
  - Hide / later work.
  - A non-owner without `users.manage` never sees the guide, but does see the animation.
  - The guide shows no data the role can't already see.
- **Full suites:** PGlite and PG16 for contract / db / api, plus web vitest, Playwright, lint and build.
- **Screenshot baselines:** don't commit Linux-made ones. Report "awaiting Windows capture" and the lead regenerates them.

## Hand-off format

```
READY <part> <title>
Branch: <name>   Commit: <sha>   Based on main: <sha>
Migrations: <list>
What: <short list, files>
Tests: new <files>; PGlite and PG16: contract x/x, db x/x, api x/x, web x/x, e2e x/x, lint clean
Bundle: first load <kB> (budget 250); welcome chunk <kB> (lazy)
Astra's review: <verdict + notes>
Risk / open: <items with options>
```
