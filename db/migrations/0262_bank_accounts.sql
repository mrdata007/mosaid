-- Bank RIBs are sealed by the API with the existing company file key. Only the
-- last four digits and operational metadata are available through the read function.
CREATE TABLE public.bank_accounts (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  id uuid NOT NULL,
  label text NOT NULL CHECK (label = btrim(label) AND char_length(label) BETWEEN 1 AND 120),
  bank_name text NOT NULL CHECK (bank_name = btrim(bank_name) AND char_length(bank_name) BETWEEN 1 AND 120),
  rib_key_id uuid NOT NULL,
  rib_enc bytea NOT NULL CHECK (
    octet_length(rib_enc) BETWEEN 44 AND 552 AND substring(rib_enc FROM 1 FOR 8) = decode('4d53445256310000', 'hex')
  ), -- M S D R V 1 header, salt, bounded ciphertext and authentication tag
  rib_last4 text NOT NULL CHECK (rib_last4 ~ '^[0-9]{4}$'),
  is_default boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, rib_key_id) REFERENCES public.company_file_keys (company_id, id),
  CHECK (NOT is_default OR active)
);

CREATE UNIQUE INDEX bank_accounts_one_default ON public.bank_accounts (company_id) WHERE is_default;
ALTER TABLE public.bank_accounts OWNER TO app_owner;
ALTER TABLE public.bank_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_accounts FORCE ROW LEVEL SECURITY;
CREATE POLICY bank_accounts_company ON public.bank_accounts FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('cash.manage')))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('cash.manage')));
REVOKE ALL ON public.bank_accounts FROM PUBLIC, app_user;

CREATE TRIGGER bank_accounts_no_delete BEFORE DELETE ON public.bank_accounts
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER bank_accounts_no_truncate BEFORE TRUNCATE ON public.bank_accounts
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();

-- Explicit projection so future columns cannot silently enter persisted audit snapshots.
CREATE FUNCTION app._bank_account_audit_snapshot(p_account public.bank_accounts) RETURNS jsonb
  LANGUAGE sql IMMUTABLE STRICT
  SET search_path = app, public, pg_temp
  AS $$
    SELECT jsonb_build_object(
      'id', p_account.id, 'label', p_account.label, 'bank_name', p_account.bank_name,
      'rib_last4', p_account.rib_last4, 'is_default', p_account.is_default, 'active', p_account.active
    )
  $$;

CREATE FUNCTION app.audit_bank_account() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_old jsonb;
  BEGIN
    IF TG_OP = 'UPDATE' THEN
      IF OLD IS NOT DISTINCT FROM NEW THEN
        RETURN NULL;
      END IF;
      v_old := app._bank_account_audit_snapshot(OLD);
    END IF;
    INSERT INTO public.audit_log (company_id, table_name, row_id, action, old_row, new_row, user_id, device_id)
    VALUES (NEW.company_id, TG_TABLE_NAME, NEW.id::text, lower(TG_OP), v_old,
      app._bank_account_audit_snapshot(NEW), app.current_user_id(), app.current_device_id());
    RETURN NULL;
  END
  $$;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE ON public.bank_accounts
  FOR EACH ROW EXECUTE FUNCTION app.audit_bank_account();

-- Same key lifecycle and conflict target as app.drive_upload_key (0064), with
-- an independent cash.manage gate. Only the API's bank write preparation calls it.
CREATE FUNCTION app.bank_account_key(p_candidate_id uuid, p_candidate_wrapped text)
  RETURNS TABLE (key_id uuid, wrapped_key text, company_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid := app.current_company_id();
  BEGIN
    PERFORM app.require_permission('cash.manage');
    IF p_candidate_id IS NULL OR p_candidate_wrapped IS NULL
       OR p_candidate_wrapped !~ '^[A-Za-z0-9_-]{1,32}:[A-Za-z0-9+/]{40,200}={0,2}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    INSERT INTO public.company_file_keys (id, company_id, wrapped_key) VALUES (p_candidate_id, c, p_candidate_wrapped)
      ON CONFLICT (company_id) WHERE retired_at IS NULL DO NOTHING;
    RETURN QUERY SELECT k.id, k.wrapped_key, k.company_id
      FROM public.company_file_keys k WHERE k.company_id = c AND k.retired_at IS NULL;
  END
  $$;

CREATE FUNCTION app.bank_accounts_list()
  RETURNS TABLE (id uuid, label text, bank_name text, rib_last4 text, is_default boolean, active boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('cash.manage');
    RETURN QUERY
      SELECT a.id, a.label, a.bank_name, a.rib_last4, a.is_default, a.active
        FROM public.bank_accounts a WHERE a.company_id = app.current_company_id()
       ORDER BY a.active DESC, a.is_default DESC, a.label, a.id;
  END
  $$;

CREATE FUNCTION app._bank_account_save_once(
  p_add boolean, p_event uuid, p_id uuid, p_label text, p_bank_name text,
  p_key_id uuid, p_rib_enc bytea, p_last4 text, p_fingerprint text
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    k text := CASE WHEN p_add THEN 'bank_account_add' ELSE 'bank_account_edit' END;
    h text;
    v uuid;
  BEGIN
    PERFORM app.require_permission('cash.manage');
    IF p_id IS NULL OR p_label IS NULL OR p_label <> btrim(p_label) OR char_length(p_label) NOT BETWEEN 1 AND 120
       OR p_bank_name IS NULL OR p_bank_name <> btrim(p_bank_name) OR char_length(p_bank_name) NOT BETWEEN 1 AND 120
       OR (p_add AND p_key_id IS NULL)
       OR num_nonnulls(p_key_id, p_rib_enc, p_last4, p_fingerprint) NOT IN (0, 4)
       OR p_last4 !~ '^[0-9]{4}$' OR p_fingerprint !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    -- The RIB fingerprint is deterministic and keyed. Neither fresh ciphertext
    -- nor the server-generated id on add participates in retry comparison.
    h := encode(sha256(convert_to(jsonb_build_array(
      CASE WHEN NOT p_add THEN p_id END, p_label, p_bank_name, p_last4, p_fingerprint
    )::text, 'UTF8')), 'hex');
    v := app._event_begin(p_event, k, h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;

    IF p_add THEN
      INSERT INTO public.bank_accounts (company_id, id, label, bank_name, rib_key_id, rib_enc, rib_last4)
      VALUES (c, p_id, p_label, p_bank_name, p_key_id, p_rib_enc, p_last4);
    ELSE
      UPDATE public.bank_accounts a
         SET label = p_label, bank_name = p_bank_name,
             rib_key_id = coalesce(p_key_id, a.rib_key_id),
             rib_enc = coalesce(p_rib_enc, a.rib_enc),
             rib_last4 = coalesce(p_last4, a.rib_last4)
       WHERE a.company_id = c AND a.id = p_id AND a.active;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    RETURN app._event_end(p_event, k, h, p_id);
  END
  $$;

CREATE FUNCTION app.bank_account_add_once(
  p_event uuid, p_id uuid, p_label text, p_bank_name text, p_key_id uuid, p_rib_enc bytea, p_last4 text, p_fingerprint text
) RETURNS uuid
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$ SELECT app._bank_account_save_once(true, p_event, p_id, p_label, p_bank_name, p_key_id, p_rib_enc, p_last4, p_fingerprint) $$;

CREATE FUNCTION app.bank_account_edit_once(
  p_event uuid, p_id uuid, p_label text, p_bank_name text, p_key_id uuid, p_rib_enc bytea, p_last4 text, p_fingerprint text
) RETURNS uuid
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$ SELECT app._bank_account_save_once(false, p_event, p_id, p_label, p_bank_name, p_key_id, p_rib_enc, p_last4, p_fingerprint) $$;

CREATE FUNCTION app._bank_account_status_once(p_set_default boolean, p_event uuid, p_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    k text := CASE WHEN p_set_default THEN 'bank_account_set_default' ELSE 'bank_account_deactivate' END;
    h text;
    v uuid;
  BEGIN
    PERFORM app.require_permission('cash.manage');
    IF p_id IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    h := encode(sha256(convert_to(p_id::text, 'UTF8')), 'hex');
    v := app._event_begin(p_event, k, h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;

    -- Serialize switches and deactivations inside a company. The unique index
    -- enforces the invariant independently, including for the migration login.
    PERFORM pg_advisory_xact_lock(hashtextextended(c::text, 262));
    IF NOT EXISTS (
      SELECT 1 FROM public.bank_accounts a WHERE a.company_id = c AND a.id = p_id AND (NOT p_set_default OR a.active)
    ) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_set_default THEN
      UPDATE public.bank_accounts a SET is_default = false WHERE a.company_id = c AND a.id <> p_id AND a.is_default;
      UPDATE public.bank_accounts a SET is_default = true WHERE a.company_id = c AND a.id = p_id AND NOT a.is_default;
    ELSE
      UPDATE public.bank_accounts a SET active = false, is_default = false WHERE a.company_id = c AND a.id = p_id AND a.active;
    END IF;
    RETURN app._event_end(p_event, k, h, p_id);
  END
  $$;

CREATE FUNCTION app.bank_account_set_default_once(p_event uuid, p_id uuid) RETURNS uuid
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$ SELECT app._bank_account_status_once(true, p_event, p_id) $$;

CREATE FUNCTION app.bank_account_deactivate_once(p_event uuid, p_id uuid) RETURNS uuid
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$ SELECT app._bank_account_status_once(false, p_event, p_id) $$;

ALTER FUNCTION app._bank_account_audit_snapshot(public.bank_accounts) OWNER TO app_owner;
ALTER FUNCTION app.audit_bank_account() OWNER TO app_owner;
ALTER FUNCTION app.bank_account_key(uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.bank_accounts_list() OWNER TO app_owner;
ALTER FUNCTION app._bank_account_save_once(boolean, uuid, uuid, text, text, uuid, bytea, text, text) OWNER TO app_owner;
ALTER FUNCTION app._bank_account_status_once(boolean, uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.bank_account_add_once(uuid, uuid, text, text, uuid, bytea, text, text) OWNER TO app_owner;
ALTER FUNCTION app.bank_account_edit_once(uuid, uuid, text, text, uuid, bytea, text, text) OWNER TO app_owner;
ALTER FUNCTION app.bank_account_set_default_once(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.bank_account_deactivate_once(uuid, uuid) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app._bank_account_audit_snapshot(public.bank_accounts), app.audit_bank_account(),
  app.bank_account_key(uuid, text), app.bank_accounts_list(),
  app._bank_account_save_once(boolean, uuid, uuid, text, text, uuid, bytea, text, text),
  app._bank_account_status_once(boolean, uuid, uuid),
  app.bank_account_add_once(uuid, uuid, text, text, uuid, bytea, text, text),
  app.bank_account_edit_once(uuid, uuid, text, text, uuid, bytea, text, text),
  app.bank_account_set_default_once(uuid, uuid), app.bank_account_deactivate_once(uuid, uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.bank_account_key(uuid, text), app.bank_accounts_list(),
  app.bank_account_add_once(uuid, uuid, text, text, uuid, bytea, text, text),
  app.bank_account_edit_once(uuid, uuid, text, text, uuid, bytea, text, text),
  app.bank_account_set_default_once(uuid, uuid), app.bank_account_deactivate_once(uuid, uuid) TO app_user;
