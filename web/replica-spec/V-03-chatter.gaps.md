# V-03-chatter — gaps (W12; specs V-03-form-chatter, V-03-chatter-note, V-03-chatter-followers, V-03-dialog-planifier-activite)

Letters = accepted reasons of plan W-D4b §3. Live = backed by an op of `contract/src/ops/chatter.ts`.

| Element | Reference | Ours | Reason / when |
|---|---|---|---|
| Envoyer un message + its composer ("À : client", Envoyer) | e-mail to the customer | stub: drawn inert in the replica build only (primary at rest, grey while Note is open), not in the pilot build | DECISIONS: e-mail needs Ali's OK and a mail service (c) |
| WhatsApp button | shown (app installed) | drop: inert in the replica build, not in the pilot build | (b) |
| Note, Publier | live | live (`notes.post`, one clientEventId per note, plain text shown as text) | — |
| Activités, dialog Planifier une activité | live | live (`activities.plan`, `activities.done`; Planifier & Marquer comme fait = plan then done; Fait & Planifier suivant keeps the dialog open) | — |
| Dialog: Type d'activité list | Odoo types incl. Vente incitative, Demander une signature, Approuver | the company's types (`activity_types.list`: À faire, Appeler, Réunion, Email, Rappel, Télécharger un document) | (b) types tied to other products are dropped (chatter design §1) |
| Dialog: Assigné à | many2one with avatar | a list of the company's members (`members.pick`), no avatar inside the field | (d) widget to be redrawn when the cataloguer measures the many2one-avatar field |
| Dialog: note editor | html editor | plain text (the chatter never stores HTML, chatter design §4) | (c) by design |
| Dialog position | centred: (575 - 405) / 2 = 85 | centred (Dialog `centered`) | — |
| Search (loupe) | Rechercher des messages | live: search box under the top bar, notes only (`chatter.thread` q) | — |
| Paperclip, composer Joindre des fichiers | attachments | stub (replica build only) | W12b (needs its own security review) (c) |
| Composer Emojis, Éditeur avancé | live | inert in the replica build, inside the composer box (F2) | (b) |
| Followers count, dropdown, Ajouter des abonnés, × | live | live (`followers.list|add|remove`); pencil "Modifier abonnement" = stub | notification settings do not exist (c) |
| Abonné(e) / Suivre, hover Désabonner | live | live (`followers.follow|unfollow`), green text #28a745, hover label | — |
| Thread message "Devis confirmé" + tracking in one message | one message per event with a body | one line per tracked field (`chatter.thread` kind tracking), creation = "Document créé" | (a) the database records changes, not Odoo's message texts |
| Tracking status labels | "Devis → Bon de commande" | a quote's states read as on its badge ("Devis → Bon de commande") | — |
| Avatars | company user picture (red "A") | drawn initials on the action teal | DECISIONS 2026-11-18: no photo of a person; (a) |
| Author names | company users | invented people | (a) |
| Note delete (author < 24 h, owner) | hover action | not drawn | the session does not give the person's own user id to the web yet (open) |
| Activity reschedule / edit | pencil on a planned activity | not drawn (`activities.reschedule` exists; Marquer comme fait and Annuler are live) | open, small |
| Systray Activités clock | counter + dropdown per model | live (`activities.my_summary`); rows are not links yet (no "my activities" screen); "Demander un document" = drop | (c) |
| List column Activités / popover V-01-actpop | clock per row coloured by state | stays a stub | **missing API field:** `quotes.list` rows have no `activityState` (`app.record_activity_state`), see W12 report |
| Systray, smart button Livraison, bookmark, pager 1 / 80 (chrome numbers) | as V-03 | as V-03 | V-03-form.gaps.md lines |

Gate 1 measures only what the catalogue measured (top bar, Envoyer un message, Note at rest / active, dialog frame
from G-13). Everything else in the table above was read from the JPEGs (sizes noted in `odoo-metrics.css`):
cataloguer to measure the thread rows, the composer box, the followers dropdown and the dialog fields.

The replica fixture adds one older invented note (15 novembre) under the reference's two messages so the page
can scroll the chatter to where the reference shows it (y 257); the thread area is a data mask.

## Gate 2 (fix pass F2 / F3, 2026-11-18)

- Gate 2 V-03-form-chatter: chrome 12.5 %, whole 10.7 %. Main cause: systray, smart button Livraison, bookmark and pager 1 / 80 in the control panel (V-03-form.gaps.md lines).
- Gate 2 V-03-chatter-note: chrome 11.4 %, whole 9.8 % (was 29.6). Main cause: the same chrome lines as V-03-form-chatter; the composer is now one box with the icon row inside (F2).
- Gate 2 V-03-chatter-followers: chrome 12.1 % (was 14.1), whole 13.0 % (was 14.7) after the V4 polish (rows 48 apart = 29 in the side image, was 34; count raised 3 px; both provisional). Main cause: chrome as V-03-form-chatter; follower rows are invented people (a); pencil stub.
- Gate 2 V-03-dialog-planifier-activite: chrome 6.4 % (was 23.5), whole 16.4 % (was 28.0; close X 30 px box with a thin cross, about 17 px, provisional). Main cause of the rest: the page behind the backdrop (smart button, pager), Assigné à without avatar (d), selected text of the reference's focused type field (a).
