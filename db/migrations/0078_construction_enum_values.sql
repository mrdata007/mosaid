-- 0078: enum values of the construction (BTP) layer (plan 2026-11-18-plan-construction.md §4, slice C1).
-- Values only: PostgreSQL refuses to USE an enum value in the transaction that adds it, and each
-- migration is one transaction (same reason as 0018 / 0063), so the values are used from 0079 on.
--   chatter record types (app.chatter_record_type):
--     site_log             journal de chantier, one day of one site (0081)
--     attendance_sheet     feuille de pointage, one site and one day (0080)
--     site_request         demande de matériaux from a site (0079)
--     equipment            a machine / vehicle / tool (0082)
--     maintenance_request  a repair or a planned service of a machine (0082)
--   Until each type is wired into app.chatter_require, it answers not_found (0064 ELSE branch).
--   location kind (app.location_kind):
--     site                 the store of one chantier, tied to its project (0079)

ALTER TYPE app.chatter_record_type ADD VALUE 'site_log';
ALTER TYPE app.chatter_record_type ADD VALUE 'attendance_sheet';
ALTER TYPE app.chatter_record_type ADD VALUE 'site_request';
ALTER TYPE app.chatter_record_type ADD VALUE 'equipment';
ALTER TYPE app.chatter_record_type ADD VALUE 'maintenance_request';

ALTER TYPE app.location_kind ADD VALUE 'site';
