-- 0902 (#142, #143): a read-only role writes nothing.
--  * app._finance_can_manage_any(): owner, or holds at least one finance manage right (the generic
--    gate the registry guard 'anyOf' mirrors, so a probe is refused 403 before input validation).
--  * finance_alert_decide_once (from 0707, the highest migration defining it): 'vu' now needs the
--    rule's manage right and refuses a self-actor like the other statuses; refused while the agent
--    is switched off (settings.enabled), as the reads already were.
--  * finance_alert_mute_once, finance_alert_unmute_once, finance_letter_mark_shared (from 0707):
--    same enabled check; mute also gets the generic manage gate; mark_shared: a non-owner gets forbidden_role (was not_found).
--  * app.require_write_member(): a member holding at least one code that is not a pure "view" code.
--  * app.register_file(5 args) (from 0323, the highest migration defining it): photos / documents
--    (catalog, material, document) need require_write_member.

CREATE FUNCTION app._finance_can_manage_any() RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_code text;
  BEGIN
    IF app.is_owner() THEN
      RETURN true;
    END IF;
    FOR v_code IN SELECT DISTINCT unnest(r.manage_codes) FROM public.finance_rule_permissions r WHERE r.kind = 'rule' LOOP
      IF app.has_permission(v_code) THEN
        RETURN true;
      END IF;
    END LOOP;
    RETURN false;
  END
  $$;
ALTER FUNCTION app._finance_can_manage_any() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._finance_can_manage_any() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._finance_can_manage_any() TO app_user;

CREATE FUNCTION app.require_write_member() RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_member();
    IF NOT EXISTS (SELECT 1 FROM public.permissions p
                    WHERE p.code !~ '\.view(_all|_movements)?$' AND app.has_permission(p.code)) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
  END
  $$;
ALTER FUNCTION app.require_write_member() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.require_write_member() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.require_write_member() TO app_user;

CREATE OR REPLACE FUNCTION app.finance_alert_decide_once(
  p_event uuid,
  p_alert_id uuid,
  p_status text,
  p_reason text DEFAULT NULL,
  p_server_mode text DEFAULT 'on'
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_user    uuid := app.current_user_id();
    v_a       public.finance_alerts%ROWTYPE;
    v_reason  text := nullif(btrim(p_reason), '');
    v_owner   boolean;
    v_self    boolean;
    h         text;
    v         uuid;
  BEGIN
    PERFORM app.require_member();
    IF NOT app._finance_can_manage_any() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF NOT app._finance_company_allowed(v_company, p_server_mode, false)
       OR NOT EXISTS (SELECT 1 FROM public.finance_agent_settings s WHERE s.company_id = v_company AND s.enabled) THEN
      RAISE EXCEPTION 'finance_agent_off';
    END IF;
    IF p_alert_id IS NULL OR p_status IS NULL OR p_status NOT IN ('vu', 'normal', 'a_corriger')
       OR (v_reason IS NOT NULL AND length(v_reason) > 500) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    h := md5(jsonb_build_array(p_alert_id, p_status, v_reason)::text);
    v := app._event_begin(p_event, 'finance_alert_decide', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT * INTO v_a FROM public.finance_alerts a WHERE a.company_id = v_company AND a.id = p_alert_id FOR UPDATE;
    IF NOT FOUND OR NOT app._finance_can_see_alert(v_a) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_owner := app.is_owner();
    v_self := (v_user = ANY (v_a.subject_actors));
    -- #142: every status, "vu" included, needs this rule's manage right; a self-actor never decides on his own record.
    IF NOT app._finance_has_manage_perm(v_a.rule) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF v_self AND NOT v_owner THEN
      RAISE EXCEPTION 'self_decision';
    END IF;
    IF p_status = 'vu' THEN
      -- S-7: "Vu" may only be set from nouveau; never overwrites normal / a_corriger or decided_by.
      IF v_a.status IN ('normal', 'a_corriger') THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      IF v_a.status = 'nouveau' THEN
        UPDATE public.finance_alerts
           SET status = 'vu',
               updated_at = now()
         WHERE id = v_a.id;
      END IF;
    ELSE
      -- Owner deciding on own record always requires a note; "normal" on A2 / A3 always requires a note.
      IF (v_self AND v_owner AND v_reason IS NULL)
         OR (p_status = 'normal' AND v_a.rule IN ('A2_bill', 'A2_expense', 'A3_cash_nodoc', 'A3_cash_count', 'A3_cash_limit') AND v_reason IS NULL) THEN
        RAISE EXCEPTION 'reason_required';
      END IF;
      UPDATE public.finance_alerts
         SET status = p_status,
             decided_by = v_user,
             decided_at = now(),
             reason = coalesce(v_reason, reason),
             updated_at = now()
       WHERE id = v_a.id;
    END IF;
    RETURN app._event_end(p_event, 'finance_alert_decide', h, v_a.id);
  END
  $$;

CREATE OR REPLACE FUNCTION app.finance_alert_mute_once(
  p_event uuid,
  p_rule text,
  p_supplier_id uuid,
  p_item_id uuid,
  p_reason text,
  p_server_mode text DEFAULT 'on'
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_reason  text := nullif(btrim(p_reason), '');
    h         text;
    v         uuid;
    v_id      uuid;
  BEGIN
    PERFORM app.require_member();
    IF NOT app._finance_can_manage_any() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF NOT app._finance_company_allowed(v_company, p_server_mode, false)
       OR NOT EXISTS (SELECT 1 FROM public.finance_agent_settings s WHERE s.company_id = v_company AND s.enabled) THEN
      RAISE EXCEPTION 'finance_agent_off';
    END IF;
    IF p_rule IS NULL OR NOT EXISTS (SELECT 1 FROM public.finance_rule_permissions r WHERE r.key = p_rule AND r.kind = 'rule') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    -- S-1 (lead decision): muting A3 (cash limit / cash) and A6 (cash sale >= 20 000 DH) is OWNER ONLY;
    -- all other rules require that rule's own manage right.
    IF p_rule IN ('A3_cash_nodoc', 'A3_cash_count', 'A3_cash_limit', 'A6_cash_sale') THEN
      IF NOT app.is_owner() THEN
        RAISE EXCEPTION 'forbidden_role';
      END IF;
    ELSIF NOT app._finance_has_manage_perm(p_rule) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF (p_supplier_id IS NULL) = (p_item_id IS NULL) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF v_reason IS NULL OR length(v_reason) > 500 THEN
      RAISE EXCEPTION 'reason_required';
    END IF;
    IF p_supplier_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.suppliers s WHERE s.company_id = v_company AND s.id = p_supplier_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_item_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = v_company AND i.id = p_item_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    h := md5(jsonb_build_array(p_rule, p_supplier_id, p_item_id, v_reason)::text);
    v := app._event_begin(p_event, 'finance_alert_mute', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT m.id INTO v_id
      FROM public.finance_mutes m
     WHERE m.company_id = v_company AND m.rule = p_rule AND m.lifted_at IS NULL
       AND m.supplier_id IS NOT DISTINCT FROM p_supplier_id
       AND m.item_id IS NOT DISTINCT FROM p_item_id;
    IF v_id IS NULL THEN
      INSERT INTO public.finance_mutes (company_id, rule, supplier_id, item_id, muted_by, reason)
      VALUES (v_company, p_rule, p_supplier_id, p_item_id, app.current_user_id(), v_reason)
      RETURNING id INTO v_id;
    END IF;
    RETURN app._event_end(p_event, 'finance_alert_mute', h, v_id);
  END
  $$;

CREATE OR REPLACE FUNCTION app.finance_alert_unmute_once(p_event uuid, p_mute_id uuid, p_server_mode text DEFAULT 'on') RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.require_owner();
    h         text;
    v         uuid;
    v_id      uuid;
  BEGIN
    IF NOT app._finance_company_allowed(v_company, p_server_mode, false)
       OR NOT EXISTS (SELECT 1 FROM public.finance_agent_settings s WHERE s.company_id = v_company AND s.enabled) THEN
      RAISE EXCEPTION 'finance_agent_off';
    END IF;
    IF p_mute_id IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    h := md5(p_mute_id::text);
    v := app._event_begin(p_event, 'finance_alert_unmute', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    UPDATE public.finance_mutes
       SET lifted_by = app.current_user_id(), lifted_at = now()
     WHERE company_id = v_company AND id = p_mute_id AND lifted_at IS NULL
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN app._event_end(p_event, 'finance_alert_unmute', h, v_id);
  END
  $$;

CREATE OR REPLACE FUNCTION app.finance_letter_mark_shared(p_letter_id uuid, p_channel text DEFAULT 'copy', p_server_mode text DEFAULT 'on') RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
  BEGIN
    PERFORM app.require_member();
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF NOT app._finance_company_allowed(v_company, p_server_mode, false)
       OR NOT EXISTS (SELECT 1 FROM public.finance_agent_settings s WHERE s.company_id = v_company AND s.enabled) THEN
      RAISE EXCEPTION 'finance_agent_off';
    END IF;
    IF p_letter_id IS NULL OR p_channel IS NULL OR p_channel NOT IN ('copy', 'share') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.finance_letters l WHERE l.company_id = v_company AND l.id = p_letter_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    INSERT INTO public.audit_log (company_id, table_name, row_id, action, old_row, new_row, user_id, device_id)
    VALUES (
      v_company, 'finance_letters', p_letter_id::text, 'update', NULL,
      jsonb_build_object('id', p_letter_id, 'event', 'shared', 'channel', p_channel),
      app.current_user_id(), app.current_device_id()
    );
  END
  $$;

-- NOTE: this 5-argument entry is THE gate for catalog / material / document uploads. The 7-argument
-- app.register_file (0064) only checks membership for those kinds; its single caller (registry drive.ts)
-- hardcodes kind 'drive' (drive.upload). Never call the 7-argument form with another kind.
CREATE OR REPLACE FUNCTION app.register_file(p_id uuid, p_kind text, p_mime text, p_bytes integer, p_sha256 text)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_kind = 'stock_destruction' THEN
      RETURN app._register_stock_destruction_scan(p_id, p_mime, p_bytes, p_sha256);
    ELSIF p_kind = 'drive' THEN
      RAISE EXCEPTION 'invalid_event';
    ELSIF p_kind IN ('catalog', 'material', 'document') THEN
      PERFORM app.require_write_member();
    END IF;
    RETURN app.register_file(p_id, p_kind, p_mime, p_bytes, p_sha256, 'none', NULL);
  END
  $$;
ALTER FUNCTION app.register_file(uuid, text, text, integer, text) OWNER TO app_owner;
ALTER FUNCTION app.finance_alert_decide_once(uuid,uuid,text,text,text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.finance_alert_decide_once(uuid,uuid,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.finance_alert_decide_once(uuid,uuid,text,text,text) TO app_user;
ALTER FUNCTION app.finance_alert_mute_once(uuid,text,uuid,uuid,text,text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.finance_alert_mute_once(uuid,text,uuid,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.finance_alert_mute_once(uuid,text,uuid,uuid,text,text) TO app_user;
ALTER FUNCTION app.finance_alert_unmute_once(uuid,uuid,text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.finance_alert_unmute_once(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.finance_alert_unmute_once(uuid,uuid,text) TO app_user;
ALTER FUNCTION app.finance_letter_mark_shared(uuid,text,text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.finance_letter_mark_shared(uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.finance_letter_mark_shared(uuid,text,text) TO app_user;
REVOKE EXECUTE ON FUNCTION app.register_file(uuid, text, text, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.register_file(uuid, text, text, integer, text) TO app_user;

-- The server-rendered PDF of a document the caller may read (POST /v1/documents/:kind/:id/pdf): any
-- member, read-only included, but only kind 'document' / application/pdf.
CREATE FUNCTION app.register_rendered_pdf(p_id uuid, p_bytes integer, p_sha256 text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_member();
    RETURN app.register_file(p_id, 'document', 'application/pdf', p_bytes, p_sha256, 'none', NULL);
  END
  $$;
ALTER FUNCTION app.register_rendered_pdf(uuid, integer, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.register_rendered_pdf(uuid, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.register_rendered_pdf(uuid, integer, text) TO app_user;
