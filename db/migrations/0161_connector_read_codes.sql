-- 0161: read codes an AI connector may use (MCP plan M2, read tool "marches").
-- 0098 marked the connector-safe codes (reads + the draft codes). The Marchés read code tenders.view
-- (tenders, lots, papers, guarantees, qualifications: never a cost, never a write) was left out; the
-- read tool marches needs it, for the roles that already hold it (Ali 2026-11-18, decision 6: same
-- permission codes, nothing extra). READ code only: tenders.manage / tenders.submit stay refused
-- through a connector, as every manage / post / record / wages / employees code.
-- Not added on purpose: projects.manage (guards projects.journal; a manage code, and the journal
-- carries note bodies): the projets tool answers "not allowed" for its journal view through a
-- connector. Production reads (runs.list / runs.get) and projects.list / get need no code (member).
UPDATE public.permissions SET connector_safe = true WHERE code IN ('tenders.view');
