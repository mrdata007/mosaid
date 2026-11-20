-- 0201: automatic e-mails, part 1 (design docs/superpowers/specs/2026-11-20-email-notifications-design.md
-- §5). REVIEW STOP: personal data (a customer's e-mail address) and consent (opt-out).
--
-- 1. customers.email (lower-case, checked shape, 254 max), customers.preferred_language ('fr' | 'ar',
--    default 'fr'; Arabic e-mails come later, 'ar' customers get French until then) and
--    customers.email_optout_at (set = no automatic e-mail at all; set by the customer's unsubscribe link
--    or by a person). Audited by the existing audit_row trigger of public.customers (0024).
--    An e-mail is NOT a legal field: legal_rev does not move and no text check is opened.
-- 2. app.set_customer_mail(customer, email, language, optout) (partners.edit, own company): one call sets
--    the three; optout true keeps the first opt-out time; false clears it. A bad e-mail or language ->
--    invalid_input; another company's customer -> not_found.
-- 3. app.customer_mail(customer) (partners.view): {email, language, optedOut} for the customer form.
--
-- Error codes: forbidden_role, not_member, not_found, invalid_input.

ALTER TABLE public.customers
  ADD COLUMN email text CHECK (email IS NULL OR (email = lower(btrim(email)) AND length(email) <= 254
                                                AND email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')),
  ADD COLUMN preferred_language text NOT NULL DEFAULT 'fr' CHECK (preferred_language IN ('fr', 'ar')),
  ADD COLUMN email_optout_at timestamptz;

CREATE FUNCTION app.set_customer_mail(p_customer_id uuid, p_email text, p_language text, p_optout boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_email text := nullif(lower(btrim(coalesce(p_email, ''))), '');
  BEGIN
    PERFORM app.require_permission('partners.edit');
    v_company := app.current_company_id();
    IF v_email IS NOT NULL AND (length(v_email) > 254 OR v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF p_language IS NULL OR p_language NOT IN ('fr', 'ar') OR p_optout IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM 1 FROM public.customers c WHERE c.company_id = v_company AND c.id = p_customer_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE public.customers c
       SET email = v_email,
           preferred_language = p_language,
           email_optout_at = CASE WHEN p_optout THEN coalesce(c.email_optout_at, now()) ELSE NULL END
     WHERE c.company_id = v_company AND c.id = p_customer_id
       AND (c.email IS DISTINCT FROM v_email OR c.preferred_language IS DISTINCT FROM p_language
            OR (c.email_optout_at IS NULL) = p_optout);
  END
  $$;

CREATE FUNCTION app.customer_mail(p_customer_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v jsonb;
  BEGIN
    PERFORM app.require_permission('partners.view');
    SELECT jsonb_build_object('email', c.email, 'language', c.preferred_language, 'optedOut', c.email_optout_at IS NOT NULL)
      INTO v
      FROM public.customers c
     WHERE c.company_id = app.current_company_id() AND c.id = p_customer_id;
    IF v IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN v;
  END
  $$;

ALTER FUNCTION app.set_customer_mail(uuid, text, text, boolean) OWNER TO app_owner;
ALTER FUNCTION app.customer_mail(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.set_customer_mail(uuid, text, text, boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.customer_mail(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_customer_mail(uuid, text, text, boolean) TO app_user;
GRANT EXECUTE ON FUNCTION app.customer_mail(uuid) TO app_user;
