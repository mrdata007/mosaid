-- 1251 (W5-7a / W5-7e): Portal contacts table (RLS by company, audited) and company-side invite/revoke/list ops.
-- Only invited, active contacts can sign in to the customer portal.

CREATE TABLE public.portal_contacts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES public.companies (id),
  customer_id   uuid NOT NULL,
  name          text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  email         text NOT NULL CHECK (char_length(btrim(email)) BETWEEN 3 AND 254 AND btrim(email) ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  phone         text NULL CHECK (phone IS NULL OR char_length(btrim(phone)) BETWEEN 6 AND 30),
  language      text NOT NULL DEFAULT 'fr' CHECK (language IN ('fr', 'ar')),
  active        boolean NOT NULL DEFAULT true,
  invited_by    uuid,
  invited_at    timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz,
  revoked_at    timestamptz,
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, customer_id) REFERENCES public.customers (company_id, id),
  FOREIGN KEY (company_id, invited_by) REFERENCES public.memberships (company_id, user_id),
  CHECK (active = (revoked_at IS NULL))
);

CREATE UNIQUE INDEX portal_contacts_company_email_uq
  ON public.portal_contacts (company_id, lower(btrim(email)));
CREATE INDEX portal_contacts_company_customer_idx
  ON public.portal_contacts (company_id, customer_id);

ALTER TABLE public.portal_contacts OWNER TO app_owner;
ALTER TABLE public.portal_contacts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.portal_contacts FROM PUBLIC, app_user, app_portal;
GRANT SELECT ON public.portal_contacts TO app_user;

CREATE POLICY portal_contacts_select ON public.portal_contacts
  FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_permission('portal.manage'))
         AND NOT (SELECT app._payroll_ai_channel()));

CREATE TRIGGER portal_contacts_audit
  AFTER INSERT OR UPDATE OR DELETE ON public.portal_contacts
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- ---------------------------------------------------------------------------------------------
-- Company-side management functions (portal.manage permission, AI channel blocked)
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.portal_contacts_list(p_customer_id uuid DEFAULT NULL) RETURNS jsonb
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

CREATE FUNCTION app.portal_contact_invite(
  p_customer_id uuid,
  p_name text,
  p_email text,
  p_language text DEFAULT 'fr'
) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_user uuid := app.current_user_id();
    v_name text := btrim(coalesce(p_name, ''));
    v_email text := lower(btrim(coalesce(p_email, '')));
    v_lang text := coalesce(nullif(btrim(p_language), ''), 'fr');
    v_customer_name text;
    v_company_name text;
    v_portal_code text;
    v_existing public.portal_contacts%ROWTYPE;
    v_id uuid;
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_permission('portal.manage');
    IF NOT app.customer_portal_enabled() THEN
      RAISE EXCEPTION 'portal_disabled';
    END IF;
    IF p_customer_id IS NULL
       OR char_length(v_name) NOT BETWEEN 1 AND 120
       OR char_length(v_email) NOT BETWEEN 3 AND 254
       OR v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
       OR v_lang NOT IN ('fr', 'ar') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT c.name INTO v_customer_name
      FROM public.customers c
     WHERE c.company_id = v_company AND c.id = p_customer_id AND c.active;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT co.name, co.portal_code INTO v_company_name, v_portal_code
      FROM public.companies co
     WHERE co.id = v_company;

    SELECT * INTO v_existing
      FROM public.portal_contacts pc
     WHERE pc.company_id = v_company AND lower(btrim(pc.email)) = v_email
     FOR UPDATE;
    IF FOUND THEN
      IF v_existing.customer_id <> p_customer_id THEN
        RAISE EXCEPTION 'email_taken';
      END IF;
      UPDATE public.portal_contacts
         SET name = v_name,
             email = v_email,
             language = v_lang,
             active = true,
             revoked_at = NULL,
             invited_by = v_user,
             invited_at = now()
       WHERE company_id = v_company AND id = v_existing.id;
      v_id := v_existing.id;
    ELSE
      INSERT INTO public.portal_contacts (company_id, customer_id, name, email, language, active, invited_by, invited_at)
      VALUES (v_company, p_customer_id, v_name, v_email, v_lang, true, v_user, now())
      RETURNING id INTO v_id;
    END IF;

    RETURN jsonb_build_object(
      'id', v_id,
      'customerId', p_customer_id,
      'customerName', v_customer_name,
      'companyName', v_company_name,
      'portalCode', v_portal_code,
      'name', v_name,
      'email', v_email,
      'language', v_lang
    );
  END
  $$;
ALTER FUNCTION app.portal_contact_invite(uuid, text, text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.portal_contact_invite(uuid, text, text, text) FROM PUBLIC, app_portal;
GRANT EXECUTE ON FUNCTION app.portal_contact_invite(uuid, text, text, text) TO app_user;

CREATE FUNCTION app.portal_contact_revoke(p_contact_id uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_permission('portal.manage');
    IF p_contact_id IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    UPDATE public.portal_contacts
       SET active = false,
           revoked_at = coalesce(revoked_at, now())
     WHERE company_id = v_company AND id = p_contact_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN true;
  END
  $$;
ALTER FUNCTION app.portal_contact_revoke(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.portal_contact_revoke(uuid) FROM PUBLIC, app_portal;
GRANT EXECUTE ON FUNCTION app.portal_contact_revoke(uuid) TO app_user;
