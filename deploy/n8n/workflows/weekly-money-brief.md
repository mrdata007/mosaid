# Monday reminder for Mosaid Finance

The lead configures the existing **Mosaid 10 — Lifecycle e-mails** workflow after approval. Locate it by webhook path `/webhook/mosaid-lifecycle`. The similarly numbered trial onboarding export handles a separate webhook. There is no second schedule in n8n.

## Configure the sending tool first

1. In Brevo, create and activate a French transactional template from [weekly-money-email-fr.html](../../../docs/weekly-money-email-fr.html). Use the approved lifecycle sender and reply address. Set the subject to **Votre point de la semaine est prêt**. Keep the fixed authenticated app link and footer. The template takes no parameters. Keep its numeric ID in the workflow.
2. In n8n, retain the existing `X-Mosaid-Key` authentication. Add an exact match on the webhook body's `event` equal to `weekly_money_brief` to the existing routing rules. Match before any language fallback or contact enrichment. Send this event only down the new branch. Preserve every other route.
3. On this branch require French, an empty name, empty parameters and a single recipient. In the existing Brevo transactional send step, set **templateId** to the fixed numeric ID from step 1. Map **to[0].email** to `{{ $json.body.email }}` when operating on the webhook input. Omit name, params, copies, attachments and dynamic subject. Do not add the recipient to a list. Keep Brevo suppression rules. Never use a template ID or URL supplied by a request.
4. Return success only on provider acceptance. Preserve retryable failures (408, 429, 5xx) and reject malformed input without sending. Avoid recording payloads, emails, response bodies and headers in execution logs. Verify the branch with a disconnected send node and the fixture below. Publish the workflow with the real mapping only after approval. An inactive webhook can return 404, a permanent failure for the sender.

Example webhook body for an offline routing check

```json
{"event":"weekly_money_brief","email":"owner@mosaid.test","name":"","lang":"fr","params":{}}
```

## Server configuration

| Variable | Service | Purpose |
| --- | --- | --- |
| `WEEKLY_MONEY_EMAIL` | api and ops | Shared opt-in feature switch, disabled by default. Only the exact lowercase word `on` enables it. |
| `N8N_LIFECYCLE_URL` | ops only | Existing HTTPS production lifecycle webhook |
| `N8N_LIFECYCLE_KEY` | ops only | Existing webhook authentication credential |

Use the existing ops database connection and `mosaid-lifecycle-send.timer`. No new database role, timer or server-side template ID is needed. Keep the switch off until the workflow is ready. Enabling a previously absent lifecycle webhook also affects other queued lifecycle events. Review those separately before changing shared settings.

After setting the switch, recreate the API service to pick up the change. Each timer invocation starts a fresh ops process. The check `deploy/mosaid.sh lifecycle-send --dry-run` reads queue counts and prints `weeklyConfigured` for the sender. It never enqueues, claims or posts. A true value confirms local settings only. It cannot verify the API configuration, provider mapping or delivery.

## Consent and rollback

Each eligible owner starts unsubscribed. Select the company, then Mosaid Finance → Synthèse hebdomadaire → « Recevoir le lien du résumé par e-mail le lundi ». Clearing this preference stops future claims for that owner and company. The app link has no company identifier. Owners with multiple companies must select the intended one. Changing verified address or losing ownership revokes consent.

The minute timer checks up to 25 subscriptions per run on Monday starting at 08:00 in Africa/Casablanca. Only a ready weekly summary qualifies. Each claim, including a retry, rechecks consent and eligibility. Delivery is at least once. A message already claimed can still arrive after opt-out. A provider acceptance followed by a lost acknowledgement can cause a duplicate.

To pause all Monday reminders, remove the weekly switch and recreate the API. Leave the shared webhook and timer running for other events. Wait for any in-flight sender before removing the branch. Pausing does not erase prior opt-ins or pending rows. Eligible rows can be retried after reactivation. Monitor sender counts, failures and `weeklyEnqueueFailed` without logging addresses.
