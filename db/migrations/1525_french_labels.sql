-- French language audit fixes (immutable forward migration):
--   1. Activity type 'upload': "Télécharger un document" -> "Importer un document" (false friend:
--      télécharger means download, not upload), and 'email': "Email" -> "E-mail" (consistent with app).
--      Only untouched seeded rows are updated; company-customised names are preserved.
--   2. Worker CIN audit log: "CIN supprimé" -> "CIN supprimée" (CIN = Carte d'Identité Nationale, feminine).

CREATE OR REPLACE FUNCTION app._seed_activity_types(p_company uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    INSERT INTO public.activity_types (company_id, key, name, icon, default_days, sort)
    VALUES (p_company, 'todo', 'À faire', 'check', 5, 1),
           (p_company, 'call', 'Appeler', 'phone', 0, 2),
           (p_company, 'meeting', 'Réunion', 'users', 0, 3),
           (p_company, 'email', 'E-mail', 'envelope', 0, 4),
           (p_company, 'reminder', 'Rappel', 'bell', 0, 5),
           (p_company, 'upload', 'Importer un document', 'upload', 0, 6)
    ON CONFLICT (company_id, key) DO NOTHING
  $$;

UPDATE public.activity_types
   SET name = 'E-mail'
 WHERE key = 'email'
   AND name = 'Email';

UPDATE public.activity_types
   SET name = 'Importer un document'
 WHERE key = 'upload'
   AND name = 'Télécharger un document';

CREATE OR REPLACE FUNCTION app.tg_worker_proposal_ids() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.worker_proposal_ids;
  BEGIN
    IF TG_OP = 'UPDATE' THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    r := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
    INSERT INTO public.audit_log (company_id, table_name, row_id, action, old_row, new_row, user_id, device_id)
    VALUES (r.company_id, TG_TABLE_NAME, r.proposal_id::text, lower(TG_OP),
            CASE WHEN TG_OP = 'DELETE' THEN jsonb_build_object('company_id', r.company_id, 'proposal_id', r.proposal_id,
                                                                'detail', 'CIN supprimée') END,
            CASE WHEN TG_OP = 'INSERT' THEN jsonb_set(to_jsonb(r), '{id_number}', '"[masqué]"') END,
            app.current_user_id(), app.current_device_id());
    RETURN NULL;
  END
  $$;
