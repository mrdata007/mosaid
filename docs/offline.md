# Work without internet

The depot and the building sites keep working when the connection drops. What they do is kept on the phone and sent when it comes back.
Code: `web/src/offline/`, `web/tools/offline-worker.mjs`, migration 1618. This page replaces section 2 of `docs/superpowers/specs/2026-11-29-pwa-architecture.md` (the "offline page only" worker was never built).

## Principles

1. **The server decides.** The phone never settles a stock level. It sends the same operations as when connected, with the same rights, PIN rules and refusals.
2. **Nothing is lost silently.** Each entry is waiting, sent, or "À vérifier" with the reason and a choice. It leaves the phone only when the server answers or the person deletes it.
3. **Nothing counts twice.** An entry keeps one `clientEventId` for life; the server answers a repeat with the first result.
4. **Movements add up, counts are checked.** (Boss, 2026-12-24.) Two people who use the same stock are both subtracted. A count carries the quantity the screen showed (`seenQtyBase`, `seenCountedQtyBase`); if the stock moved meanwhile, the server refuses (`stale`, `value_changed`) and the person recounts or keeps the figure.
5. **Names and quantities, never money.** (Boss, 2026-12-24.) `policy.ts` lists the reads that may be kept (`READS`) and empties every amount before writing.
6. **Off costs nothing.** With the feature off, the engine is not downloaded and calls go straight through (`slot.ts`).

## What works

| Works | Needs the network |
|---|---|
| Opening the app on a personal phone | Signing in, any PIN |
| Site stock: used, counted | Goods receipts |
| Material requests | Photos on a request |
| Transfers between places | Scrap, barcode scan |
| Count sheets: quantities of the listed items | Adding a found item, costs, reasons, validating the sheet |
| Roll call (`apps/pointage/outbox.ts`, older, its own list) | Signing the roll call |
| | Prices, invoices, accounting, Mosaid IA |

A movement is dated when it reaches the server, not when it was typed.

## Parts

- `slot.ts`: the only part in the first load. `sendOrKeep` is what a screen calls to write.
- `engine.ts`: reads (server first, saved copy after 6 s or no answer), the waiting list (in order, one tab at a time), the decisions.
- `answers.ts`: builds an answer from the saved copies and adds the waiting entries, so the screen shows the new quantity.
- `warm.ts`: while connected, reads ahead the person's sites, stocks and open count sheets, at most every 30 minutes.
- `start.ts`: ties all this to the session. `store.ts`: IndexedDB `mosaid-offline` (`copies`, `outbox`, `meta`).
- `tools/offline-worker.mjs`: writes `dist/sw.js` at build. It keeps the app's own files only, never an answer of the server.

### To add an operation

1. A read: add it to `READS` in `policy.ts` with its money fields, and to `warm.ts` if it must be there before being opened.
2. A write: it must take a `clientEventId`; add it to `KEEPABLE`, call it through `sendOrKeep`, and say in `answers.ts` what it changes on screen. A write that *sets* a figure must also send the figure seen.
3. A new screen: add its files to `PARTS` in `tools/offline-worker.mjs`.
4. Add a case to `web/e2e/real-api/offline.spec.ts`. It fails when a file is missing on the phone.

## Threats

| Risk | Answer |
|---|---|
| Lost or stolen phone | No money kept. Copies expire after 7 days. No session secret is readable by the page. **Accepted:** without a connection nobody can check a PIN or a revocation, so a phone opens as it was left. |
| Person removed or device revoked while offline | The server refuses at the first contact and nothing is sent. A browser no longer registered is erased; a closed session hides the copies until the same person signs in, 7 days at most. |
| Another person on the same phone | Copies and entries carry a person key (`x-mosaid-person-key`, a keyed hash made by the server). Another person sees only that somebody's work is waiting, and cannot send it. |
| Shared phone (faces) | Unsent work is kept, copies are not, and the app does not open without the network. |
| Signing out offline | Copies are erased at once; the server is told at the next contact, before anything else. Unsent work stays for the same person. |
| The phone dies just after signing in or out | Browsers write their small marks (`offline.start`) up to a minute late; the copies and the unsent work are written at once. Opening looks at the copies, not only at the mark. A sign-out made offline and lost this way is asked again at the next opening with a connection (the copies are already gone). |
| Tampering with the phone's data | Same as calling the API by hand: every entry is checked by the server. |
| Stale app after a release | Pages are asked from the server first; files are named by content; the previous version's files stay for pages still open. |

## Switches

`PWA_MODE` on the server (`off` by default, `on`, `kill`) and « Paramètres › Général » for each company (owner only). Both must be on. With either off, the next opening erases the copies and removes the worker; unsent work can still leave.

To change `PWA_MODE` on the live server: Actions › Deploy › Run workflow, « Work without internet ». The usual deploys leave it as it is. `kill` is the emergency stop.

## Tests

Whole phones: Actions › Phone trial (`web/e2e/phone/`): Android with Chrome (airplane mode, app killed, phone restarted) and the iPhone simulator with Safari (app killed), against the real server and build.

`npm run e2e:offline` (in `web/`): real server, real build, connection cut. Unit: `src/offline/__tests__`, `tools/offline-worker.test.mjs`, `db/test/offline-counts.test.ts`, and the "1618" cases of `api/test`.
