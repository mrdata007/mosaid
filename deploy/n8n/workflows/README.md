# Mosaid n8n Workflows (`n8n.mosaid.ma`)

All workflow exports in this folder are **secret-free**. Never commit real API keys, tokens, or organization IDs here—configure credentials inside the n8n editor at `https://n8n.mosaid.ma` after importing.

For the [Monday Finance reminder](weekly-money-brief.md), extend the existing lifecycle webhook in the editor. The trial onboarding export below handles a different webhook.

| File | Schedule / Trigger | What it does | Credentials / Placeholders to set |
|---|---|---|---|
| `linkedin-auto-share.json` | Daily 09:00 | Polls `https://mosaid.ma/feed.json` and auto-posts new pages to LinkedIn Page | LinkedIn OAuth2 + `YOUR_LINKEDIN_ORGANIZATION_ID` |
| `01-multichannel-social-auto-share.json` | Mon/Wed/Fri 09:00 | Auto-posts new `feed.json` pages to LinkedIn + Facebook Page + X | LinkedIn OAuth2, FB Page ID/Token, X OAuth2 |
| `02-brevo-weekly-newsletter-draft.json` | Mon 08:30 | Builds a SaaSFrame French newsletter from latest 3 `feed.json` items and saves a **draft** in Brevo | `REPLACE_WITH_BREVO_API_KEY` + Brevo `listIds` |
| `03-indexnow-auto-ping.json` | Daily 09:30 | Detects new URLs in `sitemap.xml` and submits them to IndexNow (Bing/Yandex) | `REPLACE_WITH_INDEXNOW_KEY` (host matching `.txt` in `landing/`) |
| `04-demo-lead-instant-alert.json` | POST `/webhook/mosaid-demo-lead` | Verifies `x-webhook-secret`, builds a 1-click `wa.me` reply link, emails instant alert | `REPLACE_WITH_SHARED_WEBHOOK_SECRET`, Brevo API key |
| `05-whatsapp-qualification-bot.json` | GET/POST `/webhook/whatsapp-mosaid` | Meta WhatsApp Cloud API bot with `X-Hub-Signature-256` HMAC check; routes BTP/Atelier/Négoce/Marchés | Meta verify token, Meta App Secret, WhatsApp Phone ID & Token |
| `06-lead-followup-reminders.json` | Weekdays 10:00 | Reads Google Sheet `Leads`, sends Day +2 and Day +5 follow-up digest with `wa.me` links | Google Sheets OAuth2, Sheet ID, Brevo API key |
| `07-gsc-weekly-seo-digest.json` | Mon 08:00 | Pulls 7-day Search Console queries + striking-distance (pos 8–20) keywords for `mosaid.ma` | Google OAuth2 (Search Console scope), Brevo API key |
| `08-morocco-regulatory-watchdog.json` | Wed 08:30 | Monitors Morocco tax/CNSS/BAM/PMMP news RSS for rate or law changes | Brevo API key |
| `09-competitor-sitemap-tracker.json` | Thu 08:30 | Diffs competitor sitemaps (Ovalo, Facto, DigiFacture, Nizam) and emails new pages | Brevo API key |
| `10-trial-onboarding-and-nps-drip.json` | POST `/webhook/mosaid-trial-started` | Day 1 (Excel import), Day 7 (first invoice/BL), Day 21 (1-question NPS) via Brevo | `REPLACE_WITH_SHARED_WEBHOOK_SECRET`, Brevo API key |
| `11-mosaid-site-health-check.json` | Daily 07:30 | Pings `mosaid.ma`, `feed.json`, `sitemap.xml`, `/outils/`, and `.xlsx` template; alerts on non-200 | Brevo API key |

## Importing into `n8n.mosaid.ma`
1. Open **https://n8n.mosaid.ma** → **Workflows** → **Add workflow** → menu `⋯` → **Import from File**.
2. Replace every `REPLACE_WITH_*` / `YOUR_*` placeholder and attach your n8n credentials.
3. Click **Test workflow** once before toggling **Active**.
