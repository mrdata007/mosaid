# W5-5 — Mosaid's Own Document Inbox & PWA (Research & Spec Draft)

**Date:** 2026-12-01 | **Wave:** 5 (Docs-only draft for architecture) | **Status:** Draft

---

## 1. The User Problem

Today, Moroccan SME owners receive supplier invoices, delivery slips (*bons de livraison*), and payment proofs scattered across personal WhatsApp chats, emails, and paper photos—and then lose them at month-end when the accountant asks for them. Relying on the WhatsApp Business API adds per-message fees, Meta approval friction, and privacy headaches. Instead, each company needs its own Mosaid inbox address: a simple private upload link to share with suppliers, clients, or staff, an email-in address, and the ability to install Mosaid on their phone so Android users can tap "Share → Mosaid" from any photo or PDF (with an upload link, email address, and ready-made iOS Shortcut for iPhone), landing straight in Mosaid's Boîte de réception—stored safely and filed, with automatic AI reading kept off.

---

## 2. What Mosaid Already Has (Reusable)

- **Existing Inbox ("Boîte de réception"):**
  - Tables: `public.inbox_items`, `public.inbox_item_files` (`db/migrations/0115_inbox.sql`, `0116_inbox_bin.sql`, `0200_inbox_reader.sql`, `0219_inbox_reader_gemini.sql`), `public.files`, `public.company_file_keys` (`0040_files.sql`, `0048`, `0064`), `public.drive_purge_queue`.
  - Encrypted storage & upload: `api/src/files/store.ts` (`FILES_DIR/<company_id>/<file_id>`), `api/src/files/crypto.ts` (AES-256-GCM per-company wrapped key), `api/src/files/routes.ts` (`POST /v1/files?kind=inbox`, magic-byte check via `api/src/files/sniff.ts` for JPEG/PNG/WebP/PDF, max 5 MB/file, 1–10 pages/item, SHA-256 duplicate check, 120 req/min/IP limit, sandbox CSP `sandbox; default-src 'none'` on `GET /v1/files/:id`).
  - Ops & screens: `inbox.list/counts/get/upload/reclassify/create_draft/bin/restore` (`api/src/registry/inbox.ts`, `contract/src/ops/inbox.ts`); UI in `web/src/apps/inbox/` (`pages.tsx`, `item.tsx`, `upload.tsx`, `reader-status.tsx`).
  - **`INBOX_READER` flag:** `api/src/config.ts:49` defaults to `'off'`. When off, no AI worker polls `intake.next_jobs`, items stay `status = 'received'`, and `reader-status.tsx` already shows a clear manual-filing message.
- **Existing PWA plumbing (Slice A of `docs/superpowers/specs/2026-11-29-pwa-architecture.md` already merged):**
  - Migrations `0790_install_app_switch.sql` (`companies.install_app`), `0791_enrol_short_code.sql`, `0792_device_installed_app.sql`.
  - API: `PWA_MODE` env flag (`'off' | 'on' | 'kill'`, default `'off'`, `api/src/config.ts:142`), ops `install_app.status` & `company.set_install_app` (`api/src/registry/install-app.ts`), `POST /v1/web/enrol/short`.
  - Web: `web/src/pwa/platform.ts` (`isStandalone()`, `isIos()`). Caddy (`deploy/caddy/Caddyfile`) already serves pages with `Cache-Control: no-cache` and same-origin CSP compatible with a manifest and service worker.
- **Public-route security patterns:** `api/src/auth/web-guard.ts:34` exempts `/v1/public/*` from session CSRF; `api/src/public/demo-request.ts` and `mail-unsubscribe.ts` establish reusable patterns (HMAC tokens, `@fastify/rate-limit`, `logLevel: 'warn'`, `no-store`, `no-referrer`, `noindex`, honeypot).

---

## 3. What Is Missing

- **PWA build assets & Web Share Target (Slices B–D of PWA spec not yet merged):**
  - `web/public/manifest.webmanifest` (with `share_target` using `POST` + `multipart/form-data` accepting `image/*` and `application/pdf`), `web/public/icons/*`, `<link rel="manifest">` / `apple-touch-icon` / `theme-color` in `web/index.html`.
  - Hand-written `web/public/sw.js` (plus `sw-kill.js`, `offline.html`) intercepting the `share_target` POST, stashing shared files in Cache API/IndexedDB, and redirecting to `/a/inbox/boite?shared=1` to pre-fill `UploadDialog`.
  - Ready-made **iOS Shortcut** (`.shortcut` / guided setup) posting a shared photo/PDF to the company's upload link (workaround for iOS Safari's lack of Web Share Target).
- **Push notifications (Android + iOS 16.4+ installed PWA):**
  - Zero code exists today. Needs VAPID keys (`VAPID_PUBLIC_KEY`/`PRIVATE_KEY`), `public.push_subscriptions` table (RLS per user/company), subscribe/unsubscribe ops, Web Push sender (RFC 8291 / `web-push`) triggered on new `inbox_items`, and SW `push` + `notificationclick` handlers.
- **Private upload links & schema updates:**
  - **Schema constraint to relax:** Currently `public.files.created_by` and `public.inbox_items.sender_user_id` are `NOT NULL` FKs to `memberships`, and `inbox_items.channel` only allows `'upload' | 'whatsapp'`. Must add external channels (`'upload_link'`, `'email'`, `'share_target'`), nullable `sender_user_id`/`created_by` (plus `external_sender` / `upload_link_id`), and update RLS/access helpers.
  - New `public.inbox_upload_links` table (hashed token, `company_id`, optional `partner_type` + `partner_id` for per-supplier/client links, `expires_at`, `revoked_at`, max-files/bytes quota).
  - Public endpoints `/v1/public/inbox-upload/:token` (GET company/label + POST file upload with streaming magic-byte check and AES-GCM encryption) and a lightweight, mobile-first public upload page (FR/AR, big camera/file button).
- **Email-in address & external service:**
  - Per-company inbound alias table (e.g., `<random-token>@inbox.mosaid.ma`, rotatable).
  - **External inbound email service** (none exists today; outbound uses Brevo HTTP): e.g., **Cloudflare Email Routing + Email Worker** (free/near-free) or **Brevo Inbound Parsing** / **Postmark Inbound** forwarding signed HTTPS webhooks to Mosaid, plus MIME parser extracting up to 10 JPEG/PNG/WebP/PDF attachments (≤ 5 MB each) and checking SPF/DKIM/DMARC.
- **Abuse & malware protection for public uploads:**
  - Per-link expiry (e.g., 30 days default or revocable anytime), per-IP & per-token rate limits, daily company external-upload cap, honeypot, and optional **ClamAV** (`clamd`) async/sync scan on public uploads before marking viewable (currently no AV scanner exists).

---

## 4. Moroccan Rules & Facts

- **Loi n° 09-08 (Personal data protection, Dahir n° 1-09-15 of 18 Feb 2009):**
  - Storing third-party documents (invoices, delivery slips, payment proofs, IDs, RIBs) that contain personal data (names, phone numbers, email addresses, sole-proprietor IDs) is a regulated processing activity (*traitement de données à caractère personnel*).
  - **Security & subcontractors (Art. 23–26):** The controller (the SME) and processor (Mosaid) must apply appropriate technical/organizational security (encryption at rest, access control, auditability, confidentiality/professional secrecy) governed by a written contract.
  - **Cross-border transfer (Art. 43–44):** Hosting or routing third-party documents or inbound emails through servers outside Morocco requires either a destination recognized as adequate by the CNDP or prior CNDP authorization (e.g., Form F118). *Note: Mosaid must never claim CNDP compliance or certification; legal review of hosting/email-relay regions is required (à vérifier with Moroccan counsel).*
  - Source: CNDP — [cndp.ma](https://www.cndp.ma).
- **PWA platform capabilities (verified):**
  - **Web Share Target (`share_target`):** Supported in installed PWAs on **Android** (Chrome/Edge); **NOT supported** on **iOS Safari** (even when installed to Home Screen). Source: MDN — [developer.mozilla.org](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest/Reference/share_target).
  - **Web Push Notifications:** Supported on **Android** and on **iOS / iPadOS 16.4+**, strictly **only when the web app is installed to the Home Screen** (`display: standalone`). Source: WebKit — [webkit.org](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).

---

## 5. Risks

- **Money / storage abuse:** A leaked public upload link or guessed email-in address could be spammed with large files to exhaust disk space. Mitigation: unguessable high-entropy tokens (`≥ 128-bit`), rotatable links/addresses, strict MIME magic-byte allowlist (JPEG/PNG/WebP/PDF only), 5 MB/file + daily per-link & per-company byte caps, per-IP rate limiting, and link expiry.
- **Privacy (HARD RULE):** **No HR, payslip, or CIN/payroll document uploaded to the Inbox may ever be sent to any AI model.** Keeping `INBOX_READER=off` guarantees zero AI transmission; if `INBOX_READER` is ever turned on later for a tenant, external/unclassified items must require human opt-in or strict HR exclusion. Also remind users on the public upload page not to send unrelated personal/ID documents unless requested.
- **Security (malware & phishing):** Public upload links accept untrusted files from the internet. Existing `sniff.ts` + AES-GCM encryption + `sandbox; default-src 'none'` + `nosniff` prevents stored XSS when viewing in browser, but does not stop malicious PDFs downloaded to a user's PC. Mitigation: consider ClamAV scanning (`clamd`) or PDF re-rendering/stripping before download, strip active scripts, and never expose internal company data on the public upload page (show only company display name + optional label).
- **Cost:** PWA, Web Share Target, and Web Push (VAPID) cost **0 MAD**. Inbound email via Cloudflare Email Routing is free at SME volumes (or low flat cost via Brevo/Postmark). Running `clamd` adds ~1–1.5 GB RAM on the VPS (worth checking server headroom).

---

## 6. Open Questions for Ali (Max 3)

1. **Link granularity for v1:** Should v1 offer **one rotatable link + one email address per company** (simplest for owners), or also per-supplier / per-client links so incoming files auto-tag the partner?
2. **Inbound email provider & data residency:** Which inbound email relay is acceptable given Loi 09-08 cross-border rules (e.g., Cloudflare Email Workers, Brevo Inbound — already used for outbound — or a self-hosted Postfix/Haraka receiver on Mosaid's own VPS)?
3. **Antivirus scanning on public uploads:** Do we want ClamAV (`clamd`) scanning every public-link/email file before it becomes downloadable (adds ~1.5 GB RAM on the server), or is magic-byte validation + 5 MB cap + sandboxed preview + "external sender" warning sufficient for v1?
