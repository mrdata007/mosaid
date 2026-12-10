# Tutorial recordings

Screen-recorded "how to use" videos of the web app, one per module, that double as a walk-through test.
Not run by CI. Scripts only: the videos are written outside the repo (default `C:\dev\mosaid-tutorials`, override with `TUTORIALS_OUT`) and are not committed.

Each script drives Chrome at 1280x720 in French, light theme, at human pace, with a visible cursor and a caption bar
("1. Créer un devis"). While it goes, it logs problems it sees (JavaScript errors, 4xx/5xx answers, clipped or overflowing
text, technical keys shown, money not in "23 662 312,45 DH" format, error toasts, steps that cannot be done) into
`raw/<NN>-<module>.json` with a screenshot. `node e2e/tutorials/report.mjs` turns those into `FINDINGS.md` and `README.md`
next to the videos. Each run converts the recording to `NN-module.mp4` (H.264) with ffmpeg.

## Re-run, one command per module (from `web/`)

```
npx playwright test -c playwright.tutorials.config.ts ventes
```

Modules: premiers-pas, accueil, ventes, achats, inventaire, comptabilite, calculateur, fabrication, chantiers, projets,
marches, pointage, employes-paie, documents, inbox, contacts, parametres. No name = all of them.
`TUTO_SLOW=0.3` for a quick dry run (default 1 = human pace).

## Which app

- Local (default): `BASE_URL=http://127.0.0.1:4292`, the real API on a throw-away in-memory database with an invented company
  (`e2e/real-api/server.ts`). Build with `npx vite build`, then start the API harness and `vite preview` as in `report.mjs`'s README text.
  The first run enrols the seeded owner once and keeps the session in the temp folder.
- Any other host (the live test company): `BASE_URL=https://app.mosaid.ma` and `STORAGE_STATE=<saved session file>`.
  A human creates the session once with `npx tsx e2e/tutorials/sign-in-helper.ts` (visible Chrome, the human types the PIN).
  The scripts never type a password or PIN anywhere except the local stack; if the app asks for the PIN on another host the
  module stops and notes it.

The scripts do not depend on invented record names: products, customers and suppliers are picked by position, and records
they create are named "Tuto …".
