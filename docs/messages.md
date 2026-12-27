# Messages between colleagues

People of one company write to each other in MOSAID, one to one or in groups, with photos and PDF files.
Code: migration 1628, `contract/src/ops/team-chat.ts`, `api/src/registry/team-chat.ts`, `web/src/apps/messages/`.

## Principles (Boss, 2026-12-27)

1. **Office staff only.** `team_chat.use` is not a shop-safe right, so a draft-only role (worker, shop phone) can never hold it. Drivers, sales reps and site chiefs do not get it by default; the owner may tick it for them.
2. **Management can read, and everybody knows it.** The owner, and whoever the owner gives `team_chat.monitor` to, may read every chat. The list and the writing box say so all the time.
3. **Each look is written down.** Opening a chat as a monitor writes who, which chat and when. Nobody can change or delete that log.
4. **Off until the owner turns it on.** `companies.team_chat`, in Paramètres > Métiers et paie. Off hides the app and refuses every call; nothing is deleted.
5. **Mosaid IA does not read messages.** Its calls and the connectors' calls are refused.

## Who sees what

| | People of the chat | Monitor | Others in the company | Other company |
|---|---|---|---|---|
| That the chat exists | yes | yes | no | no |
| The messages | yes (a person added later: from that moment) | yes, logged | no | no |
| A deleted message (author, within 24 h) | "Message supprimé" | the text, marked as deleted | no | no |

A chat one may not see answers `not_found`, exactly like one that does not exist.

## The walls

- The tables give `app_user` no privilege. Every read and write is an `app.team_chat_*` function, and each starts with `app._team_chat_require` (switch on, right held, not an AI).
- Company and person come from the session, never from the call.
- Somebody who leaves the company, or loses the right, is refused from the next call. Their messages stay. If they ran a group, the oldest member still there runs it.
- Files are encrypted at rest and follow the message: only a person who can read the message, or a monitor, can open them.
- Nothing of a chat goes to `audit_log`, because `audit.view` must not become a way to read messages.

| Threat | Answer | Test |
|---|---|---|
| Another company guesses an id | `not_found` | `db/test/team-chat.test.ts`, `api/test/team-chat.test.ts` |
| A colleague opens a chat they are not in | `not_found` | same |
| A monitor reads in secret | the read writes the log in the same transaction, or fails | same |
| Two people send at once, a phone sends twice | numbered under a lock; one `clientEventId` is one message | `db/test/team-chat*.concurrent.test.ts` |
| Everything together, in a real browser | | `web/e2e/real-api/messages.spec.ts` |

## How new messages arrive

The open screen asks `team_chat.state` every 3 seconds and the counter in the bar every 20 seconds; the answer is a count and two marks, and the messages are read only when a mark moved. No permanent connection to keep alive. Phone alerts are step 2.

## Known limits

- Photos and PDF only, 5 MB each. No voice message, call, or chat with clients.
- Writing needs the network.
- A file chosen but never sent stays stored.
- A company in read-only mode can read its own chats but not send. Monitoring is refused there too, because it could not be logged.
