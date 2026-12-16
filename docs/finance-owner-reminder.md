# One owner-approved receivables e-mail

In Mosaid Finance, open Créances clients, choose a due invoice or opening balance, then choose E-mail under Préparer une relance. Vérifier l’e-mail requests the current draft. Check the sender, recipient, subject and full text in the customer’s language. Only Envoyer cet e-mail authorizes delivery. No PDF, copy, bulk selection or automatic retry is available.

## Activation by the operator

1. Obtain the company's authorization and verify its own sender address with the existing Brevo account. Check the company’s saved legal contact e-mail. It must exactly match the verified address. Remove mappings promptly when authorization ends.
2. Configure the API variable `MONEY_EMAIL_SENDERS` as a JSON object mapping each approved company UUID to that exact verified address. Absence or an empty object disables this feature. Company contact settings alone cannot authorize sending. Do not use the platform sender. No user, agent or request can add a mapping.
3. Use the existing Brevo transactional JSON provider configuration (`RECOVERY_EMAIL_URL`, `RECOVERY_EMAIL_FORMAT`, `RECOVERY_EMAIL_KEY`, `RECOVERY_EMAIL_AUTH`, `RECOVERY_EMAIL_BODY`, `RECOVERY_EMAIL_FROM`). This action accepts only the standard HTTPS Brevo SMTP API endpoint. The dedicated plain-text body overrides any generic provider body or template. Configure the existing `MAIL_PUBLIC_URL` HTTPS API origin and `MAIL_UNSUBSCRIBE_SECRET` for the customer unsubscribe header. Keep every credential outside the repository.
4. Recreate the API service when configuration changes. No timer, n8n workflow or campaign is involved. To disable the action for one company, remove its mapping and recreate the API. An already claimed delivery may still finish.

## Proof and recovery

The manual-only agent draft can link to one opaque row revision. Opening it performs no mail request. The owner reviews the final wording in Finance. The API signs the exact content and current proof and rechecks the company, owner, document access, balance, due date, pauses, promises, address settings, customer opt-out, collection controls and quota before delivery. Test companies are excluded. The authorization applies to that revision and business day. No customer address goes to a model.

A claim in the existing manual collection outbox precedes the single provider call. The private claim stores IDs, a revision and the numeric facts needed to audit the accepted contact, without an address or message body. Provider acceptance records a manual e-mail reminder with the original balance. Acceptance is not proof of receipt. A refusal does not create contact history. A second attempt against the same revision is blocked.

An unknown result or an interrupted finish leaves an unresolved claim. Do not resend automatically. Reconcile it against the provider journal and the existing outbox before any further action. Unresolved attempts block further Finance e-mails on that document even after its revision changes. The separate pre-existing collection flows retain their own settings.

## Offline evidence

Use the local PGlite and mock transport fixtures in `api/test/money-email.test.ts`, the proposal boundary tests in `api/test/agent-finance.test.ts` and the UI checks in `web/src/apps/finance/__tests__/EmailReminder.test.tsx`. Never use an operational API key or real recipient to run these checks.
