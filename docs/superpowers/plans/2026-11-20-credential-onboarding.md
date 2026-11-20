# Credential onboarding — design and build plan

**Date:** 2026-11-20 · **Author:** dev-architect (Fable) · **Builders:** Opus (auth = security) · **Checker:** Sonnet · **Status:** plan, nothing built.
**Goal:** a company and its users start with **generated login credentials** handed over by the person who sets the company up; at the first connection each user sets his own e-mail and password.
**Ali (2026-11-20):** "the owner will not open the account himself, an employee will. We can just generate log in credentials, then on their first connection they can set up their email and password."
**Checked against:** main `a66ae38` (`api/src/auth/*`, migrations 0038 / 0039 / 0041 / 0043 / 0044 / 0112 / 0155 / 0156, `web/src/auth/*`, `api/src/oauth/consent.ts`, DECISIONS.md).

---

## 1. For Ali — 10 lines

1. Each person gets an **access sheet**: identifier = his phone number, plus a one-time temporary password (valid 7 days, works once). Mosaid prints the first ones; after that the company's admin prints them from Paramètres › Utilisateurs.
2. **First connection:** he types the sheet, then must choose his e-mail, his own password and his 6-digit code. Nothing in the app opens before that.
3. **Every day on his own computer:** the 6-digit code, exactly as today. The password is only asked on a **new** computer (password, then the code). No more link to ask the admin for.
4. **Money is protected as today:** the 6-digit code is asked again before payments, invoices and other sensitive actions. A stolen password alone opens nothing.
5. **Shop and site tablets do not change:** faces + code. Phones keep the QR code. People who already use Mosaid keep working with no action.
6. **The owner's seat:** the employee who sets the company up gets an **admin** account, not the owner's. The owner's account is created in his name and sleeps until he asks for his own access sheet (Mosaid calls him back on his number first). The employee can never touch it.
7. **E-mail:** recorded now, **not confirmed** until an e-mail service is connected. Meanwhile: no "forgot my password" by e-mail (the admin prints a new sheet; for the owner, Mosaid does after a call-back), and a mistyped address is not detected.
8. When the e-mail service is connected: confirmation code, "mot de passe oublié", nothing to rebuild (built now, switched off).
9. **Cost:** no new service, no new library, no monthly fee. An e-mail service later: free or a few dollars a month at this volume (to check on the provider's page the day you choose).
10. **The catch:** a password can be tried from anywhere in the world, a device link cannot. That is why a new computer needs password **and** code, wrong tries are slowed down, and the admins see a notice for every new computer.

---

## 2. What exists today (read in the code)

| Piece | Where | Consequence for this design |
|---|---|---|
| Every session belongs to an enrolled device | `auth.sessions.device_id NOT NULL`, `auth.session_context` joins `enrolled_devices` + `auth.device_secrets` | A password cannot open a session "in the air". A password login must **make the browser a device** (as owner recovery already does with an internal one-time enrolment, `auth.finish_owner_recovery`). |
| PIN: scrypt N=2^15 + `PIN_PEPPER`, counted-before-compared, lock at 5 | `api/src/auth/pin.ts`, `auth._count_attempt` / `_finish_attempt` (0156 bodies) | Kept as is. Password counters are **separate** (see §3.4). |
| One credential row per person, phone unique, e-mail unique + verification columns | `auth.credentials` (0038, 0156: `email`, `email_verified_at`, `email_code_*`) | The e-mail column and its "typed-back code" check already exist; today owner-only. Phone number is already unique and mandatory (`app.create_member`). |
| Browser login | `api/src/auth/web-routes.ts`: `/v1/web/enrol`, `/pin`, `/login`, `/logout`, `GET /session`; cookies `__Host-mo_dev` (400 d) / `__Host-mo_sess` (12 h) | New routes sit beside these, same cookies, same guard. |
| CSRF guard on every `/v1/web/*` and every cookie request | `api/src/auth/web-guard.ts` (`X-Mosaid-Web: 1` + `Origin` in `WEB_ORIGINS`, `Sec-Fetch-Site`) | New routes are under `/v1/web/` so they are covered with no change. |
| Step-up | `executor.ts` `stepUpFresh` (PIN checked within 5 min), `POST /v1/auth/step-up` | Untouched. |
| Admin limits | `app._require_user_admin`, `_guard_person`, `_covers_role`, `_refuse_other_company` | A `users.manage` holder can already not act on an owner nor on a stronger role. This is the lock on the owner seat (§6). |
| Shared device (face tiles) | 0155, `api/src/auth/shared.ts` | Untouched. One new refusal: no password login on a shared device (§5). |
| Owner recovery | 0156, `api/src/auth/recovery.ts`, `RecoverySender` (none configured in prod -> 503 `recovery_unavailable`) | The sender interface is reused for e-mail confirmation and password reset (§7). |
| Connector OAuth consent | `api/src/oauth/consent.ts`: session cookie only + fresh PIN + personal device | Untouched: sessions and step-up do not change. |
| Company creation | `api/src/cli/create-company.ts` (owner name + phone, 10-minute link), `reset-owner.ts` | Extended (§6); the link path stays. |
| Node | local 24.13.1, `api/Dockerfile` `node:24-bookworm-slim` | `crypto.argon2` exists (Node docs: added in v24.7.0; checked locally: `typeof crypto.argon2 === 'function'`). |

---

## 3. Credentials

### 3.1 Decision: what a "credential" is
- **Identifier = the person's phone number** (already unique, already mandatory, the person knows it; typed as `06…` or `+212…`, normalised by the existing `normaliseContact`). After the first connection the **e-mail works too**.
  - Rejected: a generated user name (one more thing to lose, a new column, no gain: the e-mail is just as public). Rejected: one long activation code with no identifier (fine technically, but it is not "login credentials", and the person has no lasting login name if he has no e-mail).
- **Temporary password:** 12 characters from the Crockford alphabet (no I, L, O, U), shown `XXXX-XXXX-XXXX` = 60 random bits, made by the server with `crypto.randomInt` / `randomBytes`. Dashes, spaces and case are ignored when typed.
- **Valid 7 days, works once.** A right temporary password is consumed at once; the browser then holds a 24-hour right to finish the set-up (same idea as today's 24-hour "may choose PIN" right). Not finished in 24 h -> a new sheet.
- A new sheet for the same person kills the previous one.

### 3.2 Who can generate
| Who | How | Limits |
|---|---|---|
| Mosaid staff | `npm run create-company` (first admin), new `npm run issue-credentials -- --company <id> --user <id>` (admin login to the database, as `reset-owner`) | The only way to make a sheet for an **owner**. After a call-back on the owner's known number (existing rule of `reset-owner.ts`). |
| Company admin (owner or `users.manage`) | New op `people.issue_credentials { userId }` (step-up PIN), button "Générer des identifiants" in Paramètres › Utilisateurs | Same guards as `enrolments.create`: `_require_user_admin`, `_guard_person` (never an owner, never a stronger role), `_refuse_other_company`, never a shop account. |

The API makes the password, hashes it and passes **only the hash** to the database function (same pattern as `/v1/auth/enrolments`, which passes `codeHash`). So it is a dedicated route `POST /v1/auth/credentials` that calls the op through `runOp`; the clear password is only in the HTTP answer.

**Hard rule for builders: a password, temporary or not, never goes through an op input** (`client_events` keeps op requests as `jsonb`, audits keep inputs). Password routes are dedicated routes, like the PIN routes.

### 3.3 Storage
- **argon2id, built into Node** (`node:crypto` `argon2`, no new package): `memory 19456` KiB, `passes 2`, `parallelism 1`, 32-byte tag, 16-byte random salt (one of the OWASP minimum sets), `secret` = `PIN_PEPPER` (reused: no new secret to manage), `associatedData` = `mosaid-password-v1` (so a PIN hash and a password hash can never be swapped).
- Stored as one self-describing text `argon2id$19456$2$1$<salt hex>$<hash hex>` in a new column, so the cost can be raised later (same idea as `scrypt$N$r$p$…`).
- New `api/src/auth/password.ts` (`PasswordHasher`: `hash`, `verify`, `dummy`), same shape as `PinHasher`. At most 4 hashes at once (queue), so a burst cannot eat the RAM (4 x 19 MiB).
- Start-up self-test: hash + verify one fixed value; the server refuses to start if `crypto.argon2` is missing or wrong. Review point: if the Node docs of the deployed version mark the API experimental, fall back to the existing scrypt at N=2^17 (OWASP's scrypt set; 128 MiB per hash, so the queue drops to 2). Builder checks the docs page and says which one was used.
- The temporary password uses the **same** column and the same hasher (one code path), with `pw_temporary = true` and `pw_expires_at`.
- The database never sees a password; logs never see one (Fastify logs no bodies; the new handlers log no values).

### 3.4 Wrong tries, lock-out, rate limits
- **Counted before compared**, like the PIN: `auth.begin_password_login(login)` counts under a row lock and returns the hash; the API compares; `auth.finish_password_login(...)` records the result.
- **Separate counters from the PIN** (`pw_failed_count`, `pw_locked_until`, `pw_lock_count`). Reason: the identifier is a phone number or an e-mail, which strangers know. If wrong passwords fed the PIN lock, anyone could lock the owner out of his own computer from the internet.
- **5 wrong passwords -> 15 minutes, then 30, 60 … max 24 h** (the existing scale `auth._lock_minutes`), for everybody, owner included. Never "until unlocked": a password lock only blocks **new-computer sign-ins**; computers and phones already set up keep working with the PIN. A right password starts the scale again. Each lock = a notice to the owner and admins (`password_locked`).
- Unknown identifier, locked, expired, wrong: **the same `401 invalid_login`**, after the same hashing work (`dummy()`), so nothing tells whether a number is a Mosaid user. The screen says once: "Après 5 essais, attendez 15 minutes."
- Rate limits (`@fastify/rate-limit`, already there): per IP `PASSWORD_IP_MAX_PER_MIN` (new, default 10); per identifier 10 a minute (key = hash of the normalised identifier), like the per-device limit today.
- The PIN step after the password uses the **existing** PIN counters and lock (5 tries, then locked: timed for a worker, until unlocked for owner / admin). So someone who stole a password still has only 5 guesses at the code.

### 3.5 Handing over
- Shown **once**: CLI prints it; the web shows a dialog "Fiche d'accès" with Imprimer / Copier, and "ce mot de passe ne sera plus affiché". Closing the dialog forgets it (component state only).
- The sheet: app address, identifier, temporary password, "valable jusqu'au …", "à usage unique : vous choisirez votre mot de passe".
- Mosaid procedure (one paragraph in `docs/deploy/README.md`): hand it in person or read it on a call; if sent by message, never in a group, and the person confirms he activated it.
- What makes a stolen sheet visible: it works once (the real person finds it dead), and every activation leaves a notice to the owner and admins ("X a activé son compte").

---

## 4. First connection

```
Login page (browser with no device)
  Identifiant + Mot de passe  ->  POST /v1/web/password/login
     temporary password right  ->  this browser becomes the person's device, state "needs_setup"
  Step 1  E-mail (typed twice)
  Step 2  New password (typed twice)         ->  POST /v1/web/setup { email, password }
  Step 3  6-digit code (existing screen)     ->  POST /v1/web/pin      (existing)
  Then    the code                           ->  POST /v1/web/login    (existing)  -> session
```

- **Enforced in the database, not in the screen:** the device made by a temporary password carries `must_setup`. While it is set: `auth.web_state` answers `needs_setup`; `auth.pin_context` / `auth.set_pin` refuse; `auth.begin_login` returns no row. No PIN -> no session -> no op. `auth.finish_setup` clears it after writing e-mail + password hash.
- **Password rules** (checked by the API before hashing; contract constant shared with the web):
  - 12 to 128 characters, any characters (letters of any alphabet, spaces), normalised NFKC. **No "one capital, one digit" rule and no forced change every N months** (NIST SP 800-63B-4 forbids both and asks for a blocklist instead).
  - Refused: the temporary password; the person's name, phone, e-mail local part, the company name, "mosaid"; a built-in list of common passwords; one character repeated; `123456789012`-style runs.
  - Screen help in plain French: "12 caractères ou plus. Trois mots faciles pour vous, par exemple." A live counter, no coloured "strength" guess.
  - Fields carry `autocomplete="username"` / `"new-password"` / `"current-password"` so the browser's password manager works.
- **E-mail:** lower-case, same check as 0156, unique. Typed twice. Stored with `email_verified_at = NULL`. `email_taken` if another account holds it.
- A person who already had a PIN (existing user given a sheet): step 3 is skipped; he types his existing code.

### 4.1 E-mail with no provider: what works now, what is lost
Works now: the address is recorded, shown in the profile, usable as a second identifier at login.

Lost until a provider is connected:
1. **No self-service "mot de passe oublié".** Replacement: the admin prints a new sheet; for an owner, Mosaid (`issue-credentials`) after a call-back.
2. **A mistyped address is not detected** (typed twice only). It cannot lock anyone out: the phone number still works as identifier.
3. **No proof the address is the person's.** So an unconfirmed address never receives a code, is never used for recovery (already the 0156 rule), and proves nothing about who the owner is.
4. **No e-mail alert** for a new computer or a changed password: in-app notices only.
5. Someone can record an address that is not his. Rule from day one: **a confirmed claim beats an unconfirmed one** (when the real holder confirms it later, the unconfirmed copy is cleared and its account asked for another address).

When a provider is connected (slice S4, built now, off): a banner "Confirmez votre e-mail" -> the existing code check (`auth.start_email_check` / `finish_email_check`), opened to every person instead of owners only. Nobody is blocked for an unconfirmed address; only reset by e-mail needs it.

---

## 5. How passwords live with device + PIN

| Situation | What is asked | Change |
|---|---|---|
| Own computer, already set up | 6-digit code | none |
| **New computer** | identifier + password, then the 6-digit code | new: replaces "ask the admin for a link" |
| Money / sensitive op | the code again if older than 5 min | none |
| Shared shop / site device | face + code | none |
| Phone app | QR code + code | none |
| AI connector consent | session + fresh code, personal device | none |

**Decisions**
1. **The password does not open a session. It makes the browser a device of the person; the code opens the session.** So `auth.finish_login`, sessions, step-up, cookies, the CSRF guard and the connector consent stay byte-for-byte what was reviewed. The security level stays "something you were given or know + the code with its 5-try lock".
2. **A new browser needs no admin step after a right password** (that is the point of Ali's request), but it is **not trusted until the code is typed**: the device is created "unconfirmed" with a 15-minute life; the first right code confirms it. Not confirmed in 15 minutes -> dead. At most 3 unconfirmed devices per person. A confirmed new browser = a notice to the person and to the owner / admins ("Nouveau navigateur pour X"), and it shows in Appareils where it can be revoked as today.
3. **The password never resets the code, and the code never resets the password.** A forgotten code stays what it is today (admin "Réinitialiser le code" on a chosen device; owner recovery 0156). Otherwise one secret would open everything.
4. **A browser that is a shared device refuses password login** (`shared_device`, "Cet appareil est partagé"): today a re-enrolment revokes the browser's previous device, so an employee typing his password on the shop tablet would kill the tablet.
5. **People in two companies:** password login refused with the same `invalid_login` (0041 already refuses device codes for them). Out of scope.
6. Shop accounts have no credential row: never a password.
7. Session fixation: the device secret, the session token are made by the server at the moment of success, never taken from the request; a right password revokes the browser's previous device and session and clears the session cookie (as `/v1/web/enrol` does today).
8. Password change when signed in: `POST /v1/web/account/password { current, next }` + fresh code (step-up). Other confirmed devices keep working; notice to the person.

**What is weaker than today, said plainly:** a device link could only be used by someone the admin handed it to; a password can be guessed or phished from anywhere. Compensation: 12 characters + blocklist, slowed tries, the code still needed (5 tries), notices, revocable devices. Optional later switch, not in this plan: "new computers need the admin's approval" per company.

---

## 6. The owner seat

**Options**

| | A. Employee holds the owner account | B. Employee = admin, owner seat sleeps (recommended) | C. Employee is owner, owner must confirm within N days |
|---|---|---|---|
| Set-up friction | none | none for daily work; a few owner-only settings wait | none at first |
| Risk | Employee sees profit and stock value, edits roles, links AI connectors, can lock the owner out; if he leaves, the company is hostage | Admin sees what the admin template allows (wage rates, purchase prices; not profit / stock value) | Same as A for N days; then a time bomb: the passive owner (Ali's exact case) loses his company's access |
| Take-over later | Mosaid must move ownership by hand | Owner asks for his sheet, activates, done | messy |
| New code | none | small (CLI) | a lot, plus a job that removes rights |

**Recommendation: B.**
- `create-company` takes **two people**: `--owner "Nom" --owner-phone +212…` (the real owner, from the signed order / demo request, never the employee's number) and `--admin "Nom" --admin-phone +212…` (the set-up person). It creates the owner membership (owner role, no device, no password: the `last_owner` guard is satisfied) and the admin membership (template `admin`, which holds `users.manage`), and prints **only the admin's access sheet**.
- The set-up admin can add people, print sheets, set devices, fill the company. He **cannot** act on the owner's account, give anyone the owner role, edit role permissions, link a connector or see profit / stock value: all existing rules (`_guard_person`, `_covers_role`, owner-only functions). Nothing new to build for the safeguard; tests pin it.
- **Owner take-over:** when the owner wants in, Mosaid calls him back on the owner number, runs `issue-credentials` for his seat and gives him the sheet directly. At his first connection he gets a notice listing who holds an admin role and since when. From there he can change or switch off the set-up admin and tick more rights.
- **No countdown and no automatic loss of rights.** Only a reminder to the admin and in the Mosaid `demo-requests`-style listing: "le propriétaire n'a pas encore activé son compte" (after 30 days).
- If the owner really wants the employee to have everything: the owner activates once and gives him the role himself. Mosaid never does it on the employee's word.
- Residual risk: Mosaid staff typing the employee's number as the owner's. Procedure: the owner number comes from the signed paper and is confirmed by a call; the CLI prints both numbers back and asks `--confirm`.
- The old path (owner enrols with the 10-minute link) stays with `--link`.

---

## 7. Password reset, and 0156 recovery

| | Owner recovery (0156, exists) | Password reset (new, S4) |
|---|---|---|
| Who | owners only | anyone with a **confirmed** e-mail |
| Channel | SMS or confirmed e-mail | **e-mail only** (no SMS: SIM swap, cost) |
| Gives | a new device + a new 6-digit code | a new password, nothing else |
| Does not give | a password | a device, a session, a new code |

- Same shape as 0156 so it is one mechanism to review: `POST /v1/web/password/reset/start { contact }` always answers `{ ok: true }`, sending not awaited; a request cookie binds the code to the browser; 6 digits, 10 minutes, 5 tries, 3 codes an hour and 6 a day per person, no code after 10 wrong in a day; `…/reset/finish { code, password }`. `auth.recoveries` gets a `purpose` column (`owner_pin` | `password`) so the limits are shared, not duplicated.
- After a reset: password counters cleared, unconfirmed devices of that person revoked, notice to the person and to the owner / admins. The code and confirmed devices are untouched.
- No provider -> `503 recovery_unavailable`, the link is hidden (same switch as 0156: `RecoverySender` null).
- **Until then:** staff -> the admin prints a new sheet; owner -> Mosaid after a call-back. An owner who lost his code -> 0156 (also waiting for the provider) or `reset-owner`.
- Known and accepted: whoever controls a confirmed owner e-mail can do both recoveries. That is already true of 0156 alone.

Provider (Ali's open choice since 0156; not decided here): any transactional e-mail API fits the existing `RecoverySender` (one `send`). Third-party comparison pages read today put Resend at 3 000 free a month, Brevo at 300 free a day, Amazon SES at about 0,10 USD per 1 000; **not checked on the vendors' own pages**, to do the day of the choice. Volume here is tens of mails a month.

---

## 8. Compatibility

- No data change for existing people: new columns are NULL / false. Device + PIN users, phones, shop devices, links (`enrolments.create`, "Ajouter un appareil") all work as before; a password is optional for them ("Créer un mot de passe" in the profile = an admin sheet or, later, the reset flow).
- `must_setup` lives on the **device made by a temporary password**, not on the person: giving a sheet to someone who already works on his phone never blocks his phone.
- `auth.web_state` gains one state (`needs_setup`); the web maps unknown states to the existing error view, so an old cached bundle fails safe.
- Functions are restated **from their latest body** (`_personal_device` 0038; `set_pin`, `session_context` 0156; `web_state`, `redeem_web_enrolment` 0155; `finish_login` — builder greps the last `CREATE OR REPLACE` of each and says which in the migration header).
- `api/test/health.test.ts` and `db/README.md` pin the last migration: update both.
- The every-op-every-role test, the fixed GET-route list test and the read-only-plan allow list get the new op / routes (no new GET that changes data; `people.issue_credentials` is a write, refused on a read-only plan).

---

## 9. Data model and API

**0193_password_login.sql**
- `auth.credentials` + `pw_hash text`, `pw_set_at`, `pw_temporary boolean`, `pw_expires_at`, `pw_failed_count`, `pw_locked_until`, `pw_lock_count` (CHECKs: temporary -> expiry set; length <= 512).
- `auth.device_secrets` + `must_setup boolean`, `confirm_until timestamptz` (NULL = confirmed).
- `auth._personal_device` restated: an unconfirmed device past `confirm_until` is not a device.
- `app.issue_credentials(user, pw_hash, days)` (app_user; guards of §3.2; kills the previous temporary password; event + notice).
- `auth.begin_password_login(login)` / `auth.finish_password_login(login, ok, secret_hash)` -> `('setup' | 'pin', device_id)`; internal enrolment made and redeemed inside, as `finish_owner_recovery`; single active membership, not a shop account, browser's shared-device check done by the API before (`auth.shared_device`).
- `auth.setup_context(secret_hash)` (name, phone, company name for the password rules) / `auth.finish_setup(secret_hash, email, pw_hash)`.
- Restated: `auth.web_state` (+ `needs_setup`), `auth.pin_context`, `auth.set_pin`, `auth.begin_login` (refuse on `must_setup`), `auth.finish_login` (first right code clears `confirm_until`, sends the new-browser notice).
- `auth.events.kind` + `credentials_issued`, `account_activated`, `password_set`, `password_locked`, `web_device_by_password`; `auth.account_notices.kind` + `account_activated`, `new_browser`, `password_locked`, `password_changed`.
- `app.list_members` + `has_password`, `invited_until` (for the Users screen badges).

**0194_email_and_reset.sql**
- `app.set_my_email(email)` for any person (own row), `auth.start_email_check` / `finish_email_check` opened to non-owners, "confirmed beats unconfirmed".
- `auth.change_password(token_hash, pw_hash)` (session, fresh PIN checked by the API as step-up).
- `auth.recoveries.purpose`; `auth.start_password_reset` / `auth.finish_password_reset`.

**0183: not used.** It is the spare of the Marchés-recommendations plan and sits below migrations already applied; two files are enough.

**Routes (all `/v1/web/*`, cookie + guard; bodies in `contract/`)**

| Route | Slice |
|---|---|
| `POST /v1/web/password/login { login, password }` -> `{ next: 'setup' \| 'pin' }` | S1 |
| `POST /v1/web/setup { email, password }` -> `{ needsPin }` | S1 |
| `POST /v1/auth/credentials { userId }` -> `{ login, temporaryPassword, expiresAt }` (session + step-up, through op `people.issue_credentials`) | S1 |
| `POST /v1/web/account/password`, `POST /v1/web/account/email` | S4 |
| `POST /v1/web/password/reset/start`, `/finish` | S4 |

**Files**
- New: `api/src/auth/password.ts`, `api/src/auth/password-routes.ts`, `api/src/auth/common-passwords.ts`, `api/src/cli/issue-credentials.ts`, `contract/src/auth-password.ts` (or beside the existing web auth schemas), `web/src/auth/PasswordLoginPage.tsx`, `web/src/auth/SetupPage.tsx`, `web/src/auth/AccessSheetDialog.tsx`.
- Changed: `api/src/cli/create-company.ts`, `api/src/server.ts` + `main.ts` (wire hasher, routes), `api/src/config.ts` (`PASSWORD_IP_MAX_PER_MIN`), `contract/src/ops/people.ts`, `web/src/auth/session.tsx` + `SessionGate.tsx` + `pages.tsx` + `web-api.ts`, the Users screen, i18n `auth` / settings namespaces, `docs/deploy/README.md`, `db/README.md`.

---

## 10. Tests (each is an acceptance line)

| # | Area | Must hold |
|---|---|---|
| T1 | **Brute force** | 6th wrong password in a row is refused even when right (15 min); second lock 30 min; 20 parallel tries make at most 5 comparisons; per-IP and per-identifier 429; unknown identifier and locked account answer the same body and status, and both ran the hasher. |
| T2 | Brute force, isolation | Wrong passwords never change `failed_count` / `locked_at` of the PIN; a person password-locked still signs in with his code on his own computer. Wrong codes after a right password lock as today (5). |
| T3 | **Credential reuse** | A temporary password works once; the second use = `invalid_login`. A new sheet kills the old one. The new password may not equal the temporary one. An old password fails after a change. `finish_setup` twice = refused. |
| T4 | **Expired temporary password** | Day 8 = `invalid_login` (counted). Set-up right not used in 24 h = dead; a new sheet works. Unconfirmed device after 15 min = `no_device`. |
| T5 | **First-login enforcement** | With a `must_setup` device: `GET /v1/web/session` = `needs_setup`; `/v1/web/pin` and `/v1/web/login` refused; no session row can exist; every op answers 401. After set-up + code: signed in. Weak passwords refused (each rule). |
| T6 | **Other company** | Admin of company A: `people.issue_credentials` on a user of B = `not_found`; on A's owner = `forbidden_role`; on a stronger role = `forbidden_role`; on a shop account refused; person in two companies = `other_company`. A password-made session reads nothing of B (existing isolation suite run with such a session). |
| T7 | **Step-up still required** | After password + code, a money op older than 5 min answers `pin_required`; the password is never accepted by `/v1/auth/step-up`; connector approve still needs the fresh code. |
| T8 | **CSRF** | Each new route: without `X-Mosaid-Web`, with a foreign `Origin`, with `Sec-Fetch-Site: cross-site` -> `403 bad_origin` before any counting (a forged request cannot burn tries). Login CSRF: a cross-site form cannot sign the victim's browser into another account. |
| T9 | **Session fixation** | Cookies planted before the login (device, session) are never adopted: after success both values differ, the planted ones open nothing, the previous device and session of that browser are revoked. |
| T10 | Shared device | Password login on a shared-device browser = refused, the device still shows its faces. |
| T11 | Owner seat | `create-company` with two people: owner has no device and no password; admin sheet works; admin cannot `set_role` to owner, cannot issue for the owner, cannot edit roles; `issue-credentials` CLI on the owner works; owner's first session has the admins notice. |
| T12 | Secrets | No password or temporary password in logs, `auth.events`, `client_events`, audit rows (grep the test database after the suite). Hash format parsed strictly; start-up self-test fails closed. |
| T13 | Compatibility | The existing web-login, face-login, recovery and oauth suites pass unchanged. |
| T14 | S4 | Reset: same answer for any contact; code bound to the browser; 5 tries; limits; unconfirmed e-mail never gets a code; reset touches neither code nor devices; `recovery_unavailable` without a sender. E-mail: confirmed beats unconfirmed. |

Suites on PGlite **and** real PostgreSQL (lock-out races need real row locks). Playwright: first connection end to end, new computer, wrong sheet, admin prints a sheet.

---

## 11. Slices

Branches from current main, `claude/credential-onboarding-sN`, never on main, no merge without Ali. One agent per file at a time. Builder = Opus, checker = Sonnet (different agent), verdict = Fable.

**S1 — Database + API (0193)**
`password.ts`, password routes, `people.issue_credentials` + `/v1/auth/credentials`, set-up, unconfirmed devices, notices.
Done when: T1–T10, T12, T13 green on PGlite and PostgreSQL; typecheck clean; health pin updated.
**REVIEW STOP 1 (security):** Sonnet break-attempt on the new routes + Fable verdict, **before any screen is built**. Review focus: counting order, the two counters never mixing, every restated function compared line by line with its previous body, no password in any stored row.

**S2 — Web** (after STOP 1; `web/` only)
Login form on the "no device" screen, set-up steps, code screens reused, "Générer des identifiants" + access sheet, badges "Invité · expire le …" / "Actif", notices wording.
Done when: Playwright flows green, vitest green, bundle budget held, French wording checked by Ali.
Checker: Sonnet QA on the flows (no verdict needed if S1 contract unchanged).

**S3 — Company creation and owner seat** (parallel with S2; `api/src/cli/`, `docs/deploy/`)
`create-company` two people + `--confirm`, `issue-credentials`, reminder of the sleeping owner, deploy note.
Done when: T11 green; the old `--link` path still passes its tests.
**REVIEW STOP 2 (security, short):** Fable reads the CLI and the owner-seat tests.

**S4 — E-mail for everyone, change password, reset (0194; built, off)**
Done when: T14 green with the dev log sender; production answers `recovery_unavailable`.
**REVIEW STOP 3 (security):** Sonnet + Fable, as for 0156.
Goes live only when Ali picks a provider (cost) and DNS records are set; that is its own small task.

**Final:** Fable review of S1–S4 together against this plan; `docs/testing/2026-11-19-full-erp-break-test.md` gets a credentials agent; STATUS.md + DECISIONS.md lines; Ali decides the merge and the deploy.

Order and size: S1 (largest) -> STOP 1 -> S2 ∥ S3 -> STOP 2 -> S4 -> STOP 3 -> final.

---

## 12. Risks

| Risk | Answer |
|---|---|
| Passwords reachable from the whole internet | New computer = password **and** code; slowed tries; notices; revocable devices; step-up unchanged. |
| A stranger slows someone's new-computer sign-in by typing wrong passwords on his number | Timed lock only, never touches existing devices; per-IP limits. |
| The sheet is photographed or forwarded | Works once, 7 days, activation notice; the person chooses his own password and code. |
| Whoever uses the sheet first owns the account | Inherent to any hand-over; same as today's link. Owner sheets only from Mosaid after a call-back. |
| Set-up admin abuses his rights | He has the admin template only; cannot reach the owner seat; the owner sees the admins at his first connection. |
| A restated login function drifts from its reviewed body | STOP 1 compares bodies; existing suites must pass unchanged. |
| `crypto.argon2` status on the deployed Node | Start-up self-test; scrypt N=2^17 fallback decided at STOP 1. |
| Phone app | Not covered: phones keep the QR code. A password screen in the phone app is a later slice. |
| Workers with no e-mail | They use the shared device (faces + code) and never see this flow; see question 3. |

---

## 13. Questions for Ali (each has a default; work starts on the defaults)

1. **Daily sign-in on one's own computer:** keep the 6-digit code, password only on a new computer? **Default: yes.** (Other choice: e-mail + password every day; then a stolen password alone opens the reading side of the account.)
2. **Owner seat:** the set-up employee gets an **admin** account and the owner's seat sleeps until Mosaid gives him his sheet after a call-back? **Default: yes** (option B, §6).
3. **Is the e-mail mandatory at the first connection?** **Default: yes** for everyone who gets a sheet (workers on shop tablets never get one).
4. **Password length:** **default 12 characters**, no capital / digit rule. (10 is possible; shorter is not advised.)
5. **Sheet validity:** **default 7 days**, single use. (3 days is safer, more reprints.)
6. **Common-passwords list:** start with a short built-in list plus the name / phone / company checks. Adding a public 10 000-word list means downloading one small free file: **default: not downloaded until you say OK.**
7. **E-mail provider** (still open from 0156; the only possible cost): **default: nothing now**; S4 stays switched off.
