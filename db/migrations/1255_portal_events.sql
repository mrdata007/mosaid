-- 1255 (W5-7g): Portal activity events (sign-in, view, download) — append-only, RLS by company.

CREATE TABLE public.portal_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies (id),
  customer_id uuid NOT NULL,
  contact_id  uuid NOT NULL,
  action      text NOT NULL CHECK (action IN (
                'sign_in',
                'view_invoices',
                'view_invoice',
                'download_invoice_pdf',
                'view_statement',
                'view_documents',
                'download_document'
              )),
  ref_type    text NULL CHECK (ref_type IS NULL OR ref_type IN ('invoice', 'document', 'statement')),
  ref_id      uuid NULL,
  at          timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, customer_id) REFERENCES public.customers (company_id, id),
  FOREIGN KEY (company_id, contact_id) REFERENCES public.portal_contacts (company_id, id)
);

CREATE INDEX portal_events_company_customer_at_idx
  ON public.portal_events (company_id, customer_id, at DESC);
CREATE INDEX portal_events_company_contact_at_idx
  ON public.portal_events (company_id, contact_id, at DESC);

ALTER TABLE public.portal_events OWNER TO app_owner;
ALTER TABLE public.portal_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.portal_events FROM PUBLIC, app_user, app_portal;
GRANT SELECT ON public.portal_events TO app_user;

CREATE POLICY portal_events_select ON public.portal_events
  FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_permission('portal.manage'))
         AND NOT (SELECT app._payroll_ai_channel()));

-- Append-only guard (same pattern as drive_events).
CREATE FUNCTION app._tg_portal_events_immutable() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
  AS $$
  BEGIN
    RAISE EXCEPTION 'immutable_row';
  END
  $$;
ALTER FUNCTION app._tg_portal_events_immutable() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._tg_portal_events_immutable() FROM PUBLIC, app_user, app_portal;

CREATE TRIGGER portal_events_immutable
  BEFORE UPDATE OR DELETE ON public.portal_events
  FOR EACH ROW EXECUTE FUNCTION app._tg_portal_events_immutable();

-- Automatically log a 'sign_in' event whenever a portal session is created.
CREATE FUNCTION portal._tg_session_created() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = portal, app, public, pg_temp
  AS $$
  BEGIN
    INSERT INTO public.portal_events (company_id, customer_id, contact_id, action)
    VALUES (NEW.company_id, NEW.customer_id, NEW.contact_id, 'sign_in');
    RETURN NEW;
  END
  $$;
ALTER FUNCTION portal._tg_session_created() OWNER TO app_owner;
REVOKE ALL ON FUNCTION portal._tg_session_created() FROM PUBLIC, app_user, app_portal;

CREATE TRIGGER portal_sessions_log_sign_in
  AFTER INSERT ON portal.sessions
  FOR EACH ROW EXECUTE FUNCTION portal._tg_session_created();

-- Portal-side event logger (granted ONLY to app_portal; derives company/customer/contact from session).
CREATE FUNCTION portal.record_event(
  p_token_hash text,
  p_action text,
  p_ref_type text DEFAULT NULL,
  p_ref_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = portal, app, public, pg_temp
  AS $$
  DECLARE
    v record;
    v_id uuid;
  BEGIN
    SELECT * INTO v FROM portal._verify_session(p_token_hash);
    IF p_action IS NULL OR p_action NOT IN (
      'sign_in', 'view_invoices', 'view_invoice', 'download_invoice_pdf',
      'view_statement', 'view_documents', 'download_document'
    ) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF p_ref_type IS NOT NULL AND p_ref_type NOT IN ('invoice', 'document', 'statement') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    INSERT INTO public.portal_events (company_id, customer_id, contact_id, action, ref_type, ref_id)
    VALUES (v.company_id, v.customer_id, v.contact_id, p_action, p_ref_type, p_ref_id)
    RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;
ALTER FUNCTION portal.record_event(text, text, text, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION portal.record_event(text, text, text, uuid) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION portal.record_event(text, text, text, uuid) TO app_portal;

-- Company-side activity read (portal.manage, AI channel blocked).
CREATE FUNCTION app.portal_events_list(
  p_customer_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 50
) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_lim integer := greatest(1, least(coalesce(p_limit, 50), 200));
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_permission('portal.manage');
    RETURN coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'id', e.id,
               'customerId', e.customer_id,
               'contactId', e.contact_id,
               'contactName', pc.name,
               'contactEmail', pc.email,
               'action', e.action,
               'refType', e.ref_type,
               'refId', e.ref_id,
               'at', e.at)
             ORDER BY e.at DESC, e.id)
        FROM (
          SELECT x.*
            FROM public.portal_events x
           WHERE x.company_id = v_company
             AND (p_customer_id IS NULL OR x.customer_id = p_customer_id)
           ORDER BY x.at DESC, x.id
           LIMIT v_lim
        ) e
        JOIN public.portal_contacts pc ON pc.company_id = e.company_id AND pc.id = e.contact_id
    ), '[]'::jsonb);
  END
  $$;
ALTER FUNCTION app.portal_events_list(uuid, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.portal_events_list(uuid, integer) FROM PUBLIC, app_portal;
GRANT EXECUTE ON FUNCTION app.portal_events_list(uuid, integer) TO app_user;

-- Restate app.portal_contacts_list from 1251_portal_contacts.sql to also include lastVisitAt (from portal_events).
CREATE OR REPLACE FUNCTION app.portal_contacts_list(p_customer_id uuid DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_permission('portal.manage');
    RETURN coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'id', pc.id,
               'customerId', pc.customer_id,
               'customerName', c.name,
               'name', pc.name,
               'email', pc.email,
               'language', pc.language,
               'active', pc.active,
               'invitedAt', pc.invited_at,
               'lastLoginAt', pc.last_login_at,
               'lastVisitAt', greatest(pc.last_login_at, (
                 SELECT max(e.at) FROM public.portal_events e
                  WHERE e.company_id = pc.company_id AND e.contact_id = pc.id
               )),
               'revokedAt', pc.revoked_at)
             ORDER BY pc.active DESC, pc.invited_at DESC, pc.id)
        FROM public.portal_contacts pc
        JOIN public.customers c ON c.company_id = pc.company_id AND c.id = pc.customer_id
       WHERE pc.company_id = v_company
         AND (p_customer_id IS NULL OR pc.customer_id = p_customer_id)
    ), '[]'::jsonb);
  END
  $$;
ALTER FUNCTION app.portal_contacts_list(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.portal_contacts_list(uuid) FROM PUBLIC, app_portal;
GRANT EXECUTE ON FUNCTION app.portal_contacts_list(uuid) TO app_user;
