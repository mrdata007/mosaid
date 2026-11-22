# Mosaid: customizable dashboards (Codex: Astra 6.2 plans and builds; the lead reviews)

**Repo:** GitHub `mrdata007/mosaid` (private). Base: the latest `main` (fetch first).
**Lead:** a Claude session on Ali's computer. It approves the plan, does the independent review of every part, merges and deploys. Astra (not Sol) writes the code for this feature, per Ali. **You never merge or push `main`, and you never deploy.**
**Rules:** the "Rules" section of `docs/handoff/2026-11-22-codex-sage-rest.md` holds, and wins over this file. Read `CLAUDE.md` first.

---

## What Ali wants

Every user can have **several dashboards** and **switch between them** in one tap, for example "Mon jour", "Argent" and "Chantiers". Each dashboard is a board of tiles (widgets) the user arranges by **drag and drop**. The **dashboards themselves are also drag-and-drop**: their tabs can be reordered.

Today's Accueil (`web/src/apps/accueil/`: `logic.ts`, `page.tsx`) is one fixed board of up to 14 tiles (`TILE_ORDER`), shown by right. It becomes the user's first, default dashboard.

---

## Product rules (decided by the lead for Ali)

1. **Personal, server-side.** Dashboards belong to one user in one company and follow them across devices. They are not stored in the browser. Nobody else sees them, the owner included.
2. **A dashboard stores layout only, never figures.** Each tile still fetches live data with the user's own rights, through the existing ops (`accounting.dashboard`, `purchase_orders.kpis`, `tenders.list`, `marches_reco.digest`, `stock.reorder`, …). Changing a layout never changes what a user may see.
3. **The tile catalogue is filtered by right.** The "add a tile" list shows only tiles the user may see (reuse the existing `grantsAction` / `grantsApp` logic in `logic.ts`).
   - If a role loses a right, its tile is hidden, not deleted, and comes back if the right returns.
   - A hidden tile never shows a 0. It doesn't show at all, as today.
4. **Default dashboard.**
   - On first use, the user gets "Accueil": today's tiles, in today's order, for their role.
   - "Réinitialiser" puts the current dashboard back to that default.
   - The user can't delete their last dashboard.
5. **Limits:** at most 10 dashboards per user and 24 tiles per dashboard. Names are 1–40 characters.
6. **Tile sizes:** small, medium and wide, using the current tiles' sizes as a guide. No free-form pixel grid.
7. **Editing mode.** A "Modifier" button switches the board into edit mode: tiles get a handle and a remove (×) button, plus "+ Ajouter une tuile".
   - Outside edit mode, nothing can be dragged by accident. This matters on phones.
   - Leaving edit mode saves.
   - Removing a tile or a dashboard shows an "Annuler" (undo) toast for 8 seconds.
8. **Switching dashboards.** Tabs sit above the board (on phone, a horizontal scroll or a select). Drag the tabs to reorder them. The last dashboard used is remembered per user.
9. **No PIN, ever,** for dashboards. Layout is not money (Ali's PIN rule).
10. **Plan gate.** Dashboard edits stay allowed when a company's plan is locked (read-only). They are personal layout, not business data. Coordinate with F2 (`codex/f2-plan-gate`): add these ops to the explicit allowed list with a comment.
11. **Users who read little.** Every tile keeps its icon and big figure. Dashboards can have an optional icon chosen from a short fixed set, shown on the tab.
12. **French and Arabic.** All new text goes in both `fr` and `ar` i18n. Drag and drop works the right way in right-to-left (RTL) mode.

---

## Drag and drop: requirements

- **Mouse, touch and keyboard.**
  - On touch: long-press to pick up a tile, with auto-scroll near the edges.
  - On keyboard: focus a tile, press Space to pick it up, the arrow keys to move it, Space to drop it, Escape to cancel. A screen reader announces each move.
  - Each tile also gets "Monter / Descendre" (move up / move down) in its menu, as the no-drag fallback.
- A clear drop placeholder, and smooth movement that respects `prefers-reduced-motion`.
- **Library:** no new npm package without the lead's OK.
  - Prefer pointer events plus a small in-house sortable module.
  - If Astra judges a library clearly better (for example `@dnd-kit/core` + `@dnd-kit/sortable`), say so in the plan with the reason, the size cost against the 250 kB first-load budget, and the licence. The lead decides.
  - Whatever you choose, keep it out of the first-load chunk: dashboards load with the Accueil screens.

---

## Data and server (suggested; Astra may improve it in the plan)

**Migrations:** use **0520–0529** only.

**Table `user_dashboards`:**
- columns: `id`, `company_id`, `user_id`, `name`, `icon`, `position`, `layout jsonb`, `version int`, `created_at`, `updated_at`;
- row security: a user sees and writes only their own rows in their current company;
- deleting a user or a company removes their dashboards.

**`layout` format:** an array of `{ tile: TileId, size: 's'|'m'|'w' }` in order, validated on the server:
- known tile ids only;
- no duplicates;
- at most 24 entries.

Unknown ids from an older app version are kept but not shown.

**Ops** (contract + registry + db functions, following the existing op patterns):
- `dashboards.list`: creates the default dashboard on first call.
- `dashboards.create`, `dashboards.rename` (name / icon), `dashboards.delete` (refuses the last one), `dashboards.reorder` (positions of all of the user's dashboards), `dashboards.save_layout`, `dashboards.reset`.
- Every write uses the event-id idempotency pattern the other `*_once` ops use.
- **Two devices editing at once:** `save_layout` takes `version`. If the version is stale, it returns a `conflict` error with the current layout. The web side then reloads and says "Le tableau a changé sur un autre appareil."

**Privacy and audit:** names and layouts are not sensitive, but don't log them in error bodies. No audit event is needed for layout edits.

---

## Order of work

**P. Astra writes the plan:** `docs/superpowers/plans/2026-11-2x-dashboards.md` on branch `codex/dashboards-plan`. It covers:
- the data model, ops and checks;
- the drag-and-drop approach and library decision, with the budget numbers;
- the screen states: view, edit, empty, conflict, phone, RTL;
- the test list.

Push it and **stop for the lead's OK**. No code before that.

**B1. Server:** branch `codex/dashboards-api`, migrations 0520–0529. Tests on PGlite and PG16:
- cross-user and cross-company isolation (user B can never read or write A's dashboards, even with A's id);
- layout validation;
- limits;
- default creation;
- last-dashboard refusal;
- version conflict;
- allowed while the plan is locked;
- no PIN asked.

**B2. Web:** branch `codex/dashboards-web`, cut from B1. Covers:
- tabs, switching, edit mode, drag and drop of tiles and of tabs, add/remove/resize, undo, reset;
- phone and RTL;
- keyboard drag and screen-reader announcements.

Tests:
- vitest for the logic;
- Playwright: drag a tile, drag a tab, keyboard move, phone long-press, RTL;
- new screenshot baselines. **Make them on Windows or say so clearly**: the lead's baselines are Windows-rendered, and Linux-made baselines differ in text edges.

Keep the 250 kB first-load budget, and keep `web` lint clean.

---

## Done when

- A user can create, rename, reorder (drag), switch and delete dashboards, and arrange tiles on each one by drag, keyboard or touch. Their changes appear on their other devices.
- Other users never see them.
- No tile ever shows data the user's role can't already see on today's Accueil (a test proves it for at least `ventes`, `finance` and `owner`).
- Today's Accueil looks the same for a user who never customizes anything.
- Full suites pass: contract, db, api and web on PGlite and PG16, plus Playwright, lint and build.

## Hand-off format (for each part)

```
READY <part> <title>
Branch: <name>   Commit: <sha>   Based on main: <sha>
Migrations: <list>
What: <short list, files>
Tests: new <files>; PGlite and PG16: contract x/x, db x/x, api x/x, web x/x, e2e x/x, lint clean
Bundle: first load <kB> (budget 250)
Self-check: <what Astra verified, what it did not>
Risk / open: <items with options>
```

Push only your branch. Tell Ali when a READY is pushed; he passes it to the lead.
