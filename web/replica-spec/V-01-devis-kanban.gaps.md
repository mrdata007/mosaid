# V-01-devis-kanban — gaps (W13)

Letters = accepted reasons of plan W-D4b §3.

| Element | Reference | Ours | Reason / when |
|---|---|---|---|
| Cards: names, totals, numbers | company data, S00974 | invented quotes, DV-2026-0974 / Brouillon | (a) |
| Card line 2 date | order date and time (16/11/2026 16:31:42) | quote date (date only); a draft shows its creation date and time | (a) the database stores a quote date, not a time |
| Activity clock on line 2 | clock per card coloured by state | live from the row's `activityState` (0057): overdue red, today amber, planned green, none teal #017e84 (gate 1 measured colour; the list's "none" is grey) | — ; popover on click not built (V-01-actpop, open) |
| Status pill corners | square-ish (JPEG) | radius 2 (read from the JPEG); the metrics file says 800 (pill) | cataloguer to re-measure; width / x not gated (our pill also holds the Mosaid shape, off) |
| Tooltip "Kanban" under the switcher | hover tooltip (mouse on the button) | not shown (no hover in the gate) | (a) capture state |
| Systray, Nouveau colour | as V-01 list | as V-01 list | V-01-devis-list.gaps.md |
| Grouped kanban (Regrouper par) | not captured | one column per server group (label, count, "+" opens a new quote), cards per group with groupKey, 80 per page; "Charger plus" loads the next 80 of that column (its own offset) | no reference yet: column width 300 is ours (`--o-kanban-col-w`) |
| Quick create in a column | Odoo quick-create card | "+" opens the full form | `quotes.create` needs at least one line: a card with a name only cannot be a quote (c) |
| Drag a card to another column | changes the grouped field | not built; @dnd-kit not installed | no op changes a quote's status or customer freely: status moves are send / confirm / cancel / refuse on the form (c) |
| Column progress bar | activity states per column | thin grey stub line (replica build only) | per-column counts are official figures: a server sum per group, later with (d) (verdict §5) |

## Gate 2 (fix pass, 2026-11-18)

- Gate 2 V-01-devis-kanban: chrome 7.5 %, whole 7.1 % (under 8 %; unchanged after the live clock, 2026-11-18). Main cause of the rest: systray; a few clocks of the invented data are red / amber / green where the reference's are all "none".
