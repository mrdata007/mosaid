# Messages between colleagues

People of one company write to each other in MOSAID, one to one or in groups, with photos and PDF files.
Code: migrations 1628, 1629 (alerts), 1630 and 1631 (chat on the work), `contract/src/ops/team-chat.ts`, `api/src/registry/team-chat.ts`, `api/src/team-chat/alerts.ts`, `web/src/apps/messages/`.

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
- Files are encrypted at rest and follow the message: only a person who can read the message, or a monitor whose look at that chat was logged within the hour, can open them.
- Nothing of a chat goes to `audit_log`, because `audit.view` must not become a way to read messages.

| Threat | Answer | Test |
|---|---|---|
| Another company guesses an id | `not_found` | `db/test/team-chat.test.ts`, `api/test/team-chat.test.ts` |
| A colleague opens a chat they are not in | `not_found` | same |
| A monitor reads in secret | the read writes the log in the same transaction, or fails | same |
| A send fails while the person is on another screen | the message is kept with the session's data, a box says so and the counter in the bar shows "!" until it is sent again or dropped; signing out drops it, so it never leaves under another name (closing or reloading the page loses it) | `web/src/apps/messages/__tests__/messages.test.tsx` |
| Two people send at once, a phone sends twice | numbered under a lock; one `clientEventId` is one message | `db/test/team-chat*.concurrent.test.ts` |
| Google or Apple reads an alert | encrypted for that one phone; it holds a name, never the text | `api/test/team-chat-alerts.test.ts` |
| A phone address that points at our own network | only the known push services are accepted | same |
| The next person on the phone gets the alerts | signing out, or in, ends them in the phone; a closed session gets none | `db/test/team-chat.test.ts`, `web/src/apps/messages/__tests__/alerts.test.tsx` |
| Everything together, in a real browser | | `web/e2e/real-api/messages.spec.ts` |

## How new messages arrive

The open screen asks `team_chat.state` every 3 seconds and the counter in the bar every 20 seconds; the answer is a count and two marks, and the messages are read only when a mark moved. No permanent connection to keep alive.

## Alerts on the phone (1629)

- **Asked on a tap**, in the list of chats, never by itself. Each phone or computer says yes for itself. Not offered on a shared device.
- **Who, not what.** "Salma Bennis: nouveau message", or the group's name. A locked phone on a table shows no text of a chat.
- **Quiet when it should be.** The server waits 5 seconds, then alerts only the people who have not read. One alert until the chat is read, then at most one a minute.
- **A lost alert is only an alert.** It never delays or fails the message. An address its phone service calls dead is forgotten.
- **No new secret.** The key that signs the alerts is derived from `FILES_MASTER_KEY`. Changing that key ends the alerts on every phone until the person opens MOSAID again, which turns them back on.
- **Its own worker.** `web/public/alerts-sw.js` shows the alert and opens the chat. It keeps no file and answers no page; the offline mode has a separate one (`sw.js`), and turning offline off leaves the alerts alone. The assistant's alerts (1634, `docs/assistant-alerts.md`) use the same file under their own scope: turning one off leaves the other on.
- **iPhone:** iOS 16.4 or later, and only once MOSAID is added to the home screen. The app says so.

## Chat on the work (1630, 1631)

The notes under a document (`views/chatter`) are the discussion of that document. What Messages adds to them:

- **`@name` calls a colleague.** The list holds only office staff who may already open that document. Naming never gives access: `app._chatter_visible_to` asks the document's own rule as that person, and somebody who may not open it is told nothing, even when the id is sent by hand.
- **Followers are told too.** Writing a note, or being named in one, makes one a follower. "Abonné(e)" stops it.
- **Where one sees it.** The counter in the bar, Messages > Notes, and the phone ("Vous a cité dans une note", never the text). Opening the document's notes marks them read. A person who loses the right to the document loses the line at once.
- **Marché folders** have notes (tab Notes, record type `marche_folder`, id of the project). They belong to the construction pack: pack off, they are hidden and tell nobody.
- **Not private.** Whoever may open the document reads its notes, as before. No monitoring, no log.
- **Messages off:** notes work as before, without `@`, and tell nobody.

| Threat | Answer | Test |
|---|---|---|
| A name is used to show a document to somebody | no access, no line, no alert | `db/test/team-chat-work.test.ts`, `web/e2e/real-api/messages.spec.ts` |
| The list of names tells who works elsewhere | only this company, only who may open this document | same |
| An alert shows a price on a locked phone | author and "a note", never the text or the document | `api/test/team-chat-alerts.test.ts` |

## Known limits

- One names at most 20 people in a note. Editing a note does not exist; a deleted note leaves the list.

- A person with alerts on 10 devices has the oldest one replaced by the next.

- Photos and PDF only, 5 MB each. No voice message, call, or chat with clients.
- Writing needs the network.
- A file chosen but never sent stays stored.
- A company in read-only mode can read its own chats but not send. Monitoring is refused there too, because it could not be logged.
