-- 1630: Messages step 3: a Marché folder (1627) can carry notes, followers and activities, as a quote or an order does.
-- Value only: PostgreSQL refuses to USE an enum value in the transaction that adds it (same as 1448), so it is used from 1631 on.
--   marche_folder   one folder of Marchés > Dossiers: the id is its project's (public.projects)
ALTER TYPE app.chatter_record_type ADD VALUE IF NOT EXISTS 'marche_folder';
