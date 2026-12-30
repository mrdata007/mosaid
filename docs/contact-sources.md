# Contacts from Google and from the phone

Boss, 2026-12-29: "can you make it possible for mosaid to connect to gmail; like hubspot we can transfer contact details of clients to CRM"; "businesses connect their whatsapp and email so that they can transfer their clients to their CRM automatically?". Choice the same day: Gmail and an import of phone contacts now, WhatsApp once Moroccan numbers are known to be accepted. An exception to the "fixes only" rule.

Where: CRM > Ventes > Contacts à trier. Code: migration 1635, `contract/src/ops/contact-sources.ts`, `api/src/registry/contact-sources.ts`, `api/src/contacts/`, `web/src/apps/crm/contacts/`.

## Principles

1. **Nothing enters the CRM by itself.** Everything waits in « À trier ». The person says Client (a customer), Prospect (an opportunity) or Ignorer. A phone holds family, a taxi and suppliers.
2. **The list is the person's own.** Nobody else sees it, not even the owner of the company. What is kept becomes the company's.
3. **Contacts only, never an e-mail.** Two read-only Google rights: saved contacts, and the addresses Gmail kept by itself. No right that opens the mailbox is asked for.
4. **The phone's file is read in the browser.** Names, companies, phones, e-mails and the city are sent; photos, notes, birthdays and street addresses never leave the device.
5. **Never twice.** Same phone or e-mail as a client or an opportunity the person may see: shown under « Déjà dans MOSAID ». A contact already sorted does not come back.
6. **Kept or forgotten.** Once sorted, the name, phone and e-mail leave the list (they live on the client). Ignored: erased after 30 days. A fingerprint stays, so that the contact does not return.
7. **The usual doors.** A client is created by the same function as when it is typed: same rights, same check, same journal.

## Rights

`crm.view` and `crm.manage` open the screen. « Client » also needs `partners.view` and `partners.edit`. Not for a shop account, an AI or a connector. Plan: Pro (a CRM write).

## Google: how it goes

1. « Connecter Google » → `POST /v1/contact-sources/google/start`: a one-time state (10 minutes, this person, this company; only its hash is stored) and a PKCE secret, sealed.
2. Google sends the person back to `/google/retour`. The page empties the address bar, then sends the answer once in a POST body (`…/finish`).
3. The server exchanges it and keeps the refresh key sealed with `FILES_MASTER_KEY`, tied to this company and person.
4. A round every 15 seconds reads the accounts that are due: at once after connecting, then every hour, only what changed. The rows are written as the person, who must still hold `crm.manage`.
5. « Déconnecter »: the key is deleted here first, then taken back at Google; Google contacts not sorted yet are erased, except those the phone brought too. Everyone can always disconnect their own account, even without `crm.manage`, on a lower plan or on a read-only account.
6. If a connection cannot be kept (rights unticked, an error on our side), the key is taken back at Google at once, unless the same account is connected elsewhere.
7. A list holds 10 000 contacts to sort. When it is full the card says so, and the next look is complete again, so nothing is lost.
8. 30 days without a successful read (right lost, plan ended, access cut): as if disconnected.

## Threats

| Threat | Answer | Test |
|---|---|---|
| A colleague or another company reads the list | own rows only, no table grant, row policy | `api/test/contact-sources.test.ts`, `db/test/rls-meta.test.ts` |
| Someone sends the owner a link that connects a stranger's Google | the state belongs to the person and company that left, works once, 10 minutes | same |
| The Google key leaks from a backup | sealed, tied to its company and person; the master key is not in the database | same |
| The key or Google's answer in a log or an address | POST bodies, codes and counts in the logs, address bar emptied | same, `web/e2e/real-api/contacts.spec.ts` |
| The « Connecter » button sends the browser elsewhere | only `https://accounts.google.com`, checked in the browser too | `web/src/apps/crm/__tests__/contacts.test.tsx` |
| Somebody loses the right, or leaves | loses the right: nothing more is read (looked at again the next day); leaves: the list and the key are deleted | `api/test/contact-sources.test.ts` |
| A contact that came from two places disappears with one of them | every origin is kept (`found_contact_origins`); it leaves when nobody brings it any more | same |
| An assistant or a connector reads private contacts | refused in the database | same |
| A hostile contacts file | cut, cleaned, counted (200 a call, 10 000 a list), never run | `web/src/apps/crm/contacts/__tests__/vcard.test.ts` |
| A sort touches somebody else's contact | answered « gone », nothing written | `api/test/contact-sources.test.ts` |

## Known limits

- **The real Google has never been tried**: there is no Google project for MOSAID yet. The tests use an invented Google.
- Two people who share one landline are seen as one contact.
- A fingerprint is not a secret: who holds the whole database could guess a phone number from it. It is there to recognise, not to hide.
- An ignored contact cannot come back after 30 days: its details are gone.
- The phone's own picker exists in Chrome on Android only. Elsewhere: the `.vcf` file.
- Changing `FILES_MASTER_KEY` cuts the accounts; people connect again.
- Law 09-08: having a contact is not a consent to advertising. MOSAID sends nothing to these contacts.

## Switching Google on (once)

Needs a Google account of MOSAID, not a personal one.

1. console.cloud.google.com: new project « MOSAID ». APIs: enable **People API**.
2. Consent screen: external; name, logo, support address; home page and privacy policy on `mosaid.ma`; prove `mosaid.ma` in Search Console. The privacy policy must say what is read, why, how long it is kept, and that Google data follows Google's « Limited Use » rules.
3. Rights to declare: `openid`, `email`, `contacts.readonly`, `contacts.other.readonly`.
4. Credentials: OAuth client, type web application. Return address, word for word: `https://app.mosaid.ma/google/retour`.
5. The client id and secret go in the server's env file: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, then `GOOGLE_CONTACTS=on`. Never in the repository or a message.
6. Send for verification, with an unlisted video: connect, the consent screen, the list, disconnect. Until it is approved, Google shows a warning and stops at 100 people for the life of the project. Test with a few listed test users first.

Why each right, for the form: « Contacts: the user picks which of their saved contacts become customers in their own CRM. Other contacts: the same for the people they already write to. Read only. Nothing is imported without the user's choice, nothing is shared or used for advertising. »

With `GOOGLE_CONTACTS=off` the Google card is hidden and the phone's file works. The hourly clean-up (ignored for 30 days, people who left) runs on every server, Google on or off.

## WhatsApp, later

The official way is Meta's « coexistence » (WhatsApp Business app only). It gives a name and a number, then what changes. To settle before building: try one Moroccan WhatsApp Business number, and register MOSAID as a Tech Provider (company papers). The list is ready for a third source: same table, same sorting.
