# AI providers as data processors: CNDP note (Law 09-08)

For the lawyer's CNDP brief. Written 2026-11-20, when Google Gemini was added next to Anthropic Claude.
Not legal advice: these are the facts the lawyer needs. **No customer data may go to Gemini in production
before the lawyer's view.** Ali turns each AI switch on per company; all switches are off by default.

## What is sent

| Use | Sent to the model | Personal data in it |
|---|---|---|
| Marchés: reading a tender file | The tender PDFs the user picked (RC, CPS, BDP, notice) + the sector pack + up to 30 past corrections of that company | Usually little: buyer contact names, phone numbers, signatures |
| Marchés: go / no-go advice | The facts list of `app.ai_tender_go_begin` (0141): the tender's notice fields and the company facts that function lists (nothing else may reach the model) | Company data; few personal data |
| Inbox reading (when a real reader is switched on) | Page images / PDFs of supplier invoices, delivery slips, payment proofs | Names, phone numbers, signatures, sometimes bank details |

Never sent: passwords, PIN codes, face photos, payroll, voice recordings (no AI path sends them today).
No prompt or answer is stored by Mosaid. Only the checked proposal, token counts and cost are kept (0140/0141).

## Google (Gemini API, model `gemini-4-neon`)

Source: Google's official pages, read 2026-11-20. The `ai.google.dev/gemini-api/docs/*` addresses now redirect to `aistudio.google.com/docs/*`.

- **Role:** a data processor. Paid-tier prompts and answers are processed under Google's *Data Processing Addendum for Products Where Google is a Data Processor* (https://aistudio.google.com/docs/terms#data-use-paid).
- **Training:** paid-tier prompts and answers are **not** used to improve Google's products. The pricing page says "Used to improve our products: No" for Neon (https://aistudio.google.com/docs/pricing#gemini-4-neon). The **free tier is different and must never be used**: Mosaid's key must sit on a billing-enabled (paid) project.
- **Retention:** Google logs prompts and answers "for a limited period of time" to detect abuse (Prohibited Use Policy), for safety and for legal disclosures. **The number of days is not stated** on the pages we read: ask Google or check the DPA. Our requests set `store: false`, so Google keeps no copy of the interaction for later retrieval. The abuse log above still applies.
- **Where:** the endpoint is `generativelanguage.googleapis.com`, a global endpoint. Google says data "may be stored transiently or cached in any country in which Google or its agents maintain facilities". **No data-residency option was found** for the Gemini API. Vertex AI (Google Cloud) offers regional endpoints, but that is a different product, contract and client, and is not built.
- **Not used:** Grounding with Google Search (it stores prompts and answers for 30 days) and any tool. The client sends no tool.
- **Transfer abroad:** yes. Data goes to the USA and other countries, so it is an international transfer that needs a legal basis or a CNDP authorisation, like Anthropic.

## Anthropic (Claude API), for comparison

Same role (processor), the API is not used for training by default, global endpoint `api.anthropic.com` (USA). Still to confirm with Anthropic: the retention period and the zero-retention option (see `docs/superpowers/plans/2026-11-18-whatsapp-inbox.md`).

## To do before any company is switched to Gemini

1. The lawyer adds Google (Gemini API) to the CNDP brief next to Anthropic, Meta and the host.
2. Ali checks that the Google Cloud project behind `GEMINI_API_KEY` has billing on (paid tier), and accepts the DPA in the console.
3. Ask Google: the abuse-log retention period, and whether a zero-retention / no-logging option exists for this project.
4. Customer contract: a clause naming the AI processors (Anthropic, Google).
