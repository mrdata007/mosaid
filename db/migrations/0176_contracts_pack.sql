-- 0176: the construction pack (0175) covers Marchés MP3 too (contracts and décomptes, 0130-0134).
-- app.construction_pack_codes() restated from its only body (0175) + contracts.view / contracts.manage /
-- contracts.post: while the pack is off, me.permissions leaves them out (the web hides Marchés,
-- Décomptes, Paiements). The API refuses the MP3 ops with 403 pack_off by their name prefixes
-- (contract/src/ops/pack.ts). Nothing else changes; no row is touched.
-- NOTE for the merge: 0177 (construction-pack follow-up) restates the same function; whichever lands
-- second must restate it from the other's body so neither list is lost.

CREATE OR REPLACE FUNCTION app.construction_pack_codes() RETURNS text[]
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT ARRAY['sites.view', 'sites.view_all', 'sites.manage', 'site_requests.draft',
                 'attendance.draft', 'attendance.approve', 'tenders.view', 'tenders.manage', 'tenders.submit',
                 'contracts.view', 'contracts.manage', 'contracts.post']
  $$;
