-- 0063: chatter record types of the four new apps (plan 2026-11-18-plan-new-apps.md §2, slice D1).
-- Values only: PostgreSQL refuses to USE an enum value in the transaction that adds it, and each
-- migration is one transaction (same reason as 0018), so the values are used from 0064 on.
--   drive_document   Drive document (0064)
--   project_task     Projets task (0066)
--   opportunity      CRM card (0067)
--   tender           Marchés: appel d'offres (0068)
--   public_contract  Marchés: marché (0070)
--   guarantee        Marchés: caution (0068 / 0070)
--   decompte         Marchés: décompte (0071)
--   inbox_item       inbox item (0065)
-- Until each table exists, app.chatter_require answers not_found for its type (0064 restates it
-- with an ELSE branch: a value without its table never raises case_not_found).

ALTER TYPE app.chatter_record_type ADD VALUE 'drive_document';
ALTER TYPE app.chatter_record_type ADD VALUE 'project_task';
ALTER TYPE app.chatter_record_type ADD VALUE 'opportunity';
ALTER TYPE app.chatter_record_type ADD VALUE 'tender';
ALTER TYPE app.chatter_record_type ADD VALUE 'public_contract';
ALTER TYPE app.chatter_record_type ADD VALUE 'guarantee';
ALTER TYPE app.chatter_record_type ADD VALUE 'decompte';
ALTER TYPE app.chatter_record_type ADD VALUE 'inbox_item';
