# V-06 Équipes commerciales (dashboard kanban) and V-21 (configuration list) — gaps

| Element | Reference | Ours | Reason |
|---|---|---|---|
| Whole screen: team cards (Analyse des ventes, N Devis, N Commandes à facturer, weekly bar chart, objectif de facturation), ⋮ menu, Configuration › Équipes commerciales list | live | **pilot build: both menu entries absent** (verdict V4 §7, `replicaOnly`); **replica build: stub** (the entries open the "Cet écran arrive bientôt." empty state); no gate 1 / 2 | (c) the database has no sales team (no table, no op). Needs a data plan from Fable first (team, leader, members, invoicing target; then the counts by team on quotes / orders). Until then nothing is drawn, so nothing is invented. |
