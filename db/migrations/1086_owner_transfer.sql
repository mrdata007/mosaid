-- 1086: owner transfer (PIN + new-owner confirmation, one owner at every instant, audited,
-- reversible only by the new owner, pending nominee protected from admin takeover).
--
-- Restated functions (body copied from APPLIED LAST migration, OWNER/REVOKE/GRANT restated):
--   app._guard_person(uuid, uuid)                        from 0039_people_and_setup.sql:97-114
--   app.create_enrolment(uuid, boolean, text, text, text) from 0791_enrol_short_code.sql:18-61
--   app.my_notices()                                     from 0194_email_and_reset.sql:620-635
--   auth.events kind CHECK                               from 0691_first_login_resumes_pin.sql:42-52
--   auth.account_notices kind CHECK                      from 0993_live_instrument_print.sql:471-474

-- ---------------------------------------------------------------------------------------------
-- 1. Transfer requests table (audited, forced RLS, definer functions only)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.owner_transfers (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL REFERENCES public.companies (id),
  from_user_id   uuid NOT NULL,
  to_user_id     uuid NOT NULL,
  demote_role_id uuid NOT NULL,
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'cancelled', 'expired')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
  decided_at     timestamptz,
  decided_by     uuid,
  -- One security e-mail per event to the owner who gives up the company (see app.owner_transfer_mail_to).
  requested_mailed_at   timestamptz,
  transferred_mailed_at timestamptz,
  CHECK (from_user_id <> to_user_id),
  CHECK ((status = 'pending') = (decided_at IS NULL)),
  FOREIGN KEY (company_id, from_user_id) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, to_user_id) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, demote_role_id) REFERENCES public.company_roles (company_id, id),
  FOREIGN KEY (company_id, decided_by) REFERENCES public.memberships (company_id, user_id)
);

CREATE UNIQUE INDEX owner_transfers_one_pending_uq ON public.owner_transfers (company_id) WHERE status = 'pending';
CREATE INDEX owner_transfers_company_idx ON public.owner_transfers (company_id, created_at DESC);

ALTER TABLE public.owner_transfers OWNER TO app_owner;
ALTER TABLE public.owner_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.owner_transfers FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.owner_transfers FROM PUBLIC;
REVOKE ALL ON public.owner_transfers FROM app_user;
CREATE POLICY owner_transfers_company ON public.owner_transfers FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id())) WITH CHECK (company_id = (SELECT app.current_company_id()));

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.owner_transfers
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- ---------------------------------------------------------------------------------------------
-- 2. auth.events and auth.account_notices kinds (from 0691)
-- ---------------------------------------------------------------------------------------------

ALTER TABLE auth.events DROP CONSTRAINT events_kind_check;
ALTER TABLE auth.events ADD CONSTRAINT events_kind_check CHECK (kind IN (
  'enrolment_created', 'device_enrolled', 'pin_set', 'locked', 'unlocked', 'device_revoked',
  'member_created', 'shop_account_created', 'member_deactivated', 'member_reactivated', 'pin_reset', 'role_assigned',
  'member_renamed', 'face_changed', 'enrolment_cancelled',
  'recovery_requested', 'recovered', 'recovery_email_set', 'recovery_email_code', 'recovery_email_verified',
  'recovery_channel_set',
  'credentials_issued', 'account_activated', 'password_set', 'password_locked', 'web_device_by_password',
  'email_set', 'email_cleared', 'password_changed', 'password_reset_requested', 'password_reset',
  'password_unlocked',
  'pin_setup_resumed',
  'owner_transfer_requested', 'owner_transfer_cancelled', 'owner_transferred'));

ALTER TABLE auth.account_notices DROP CONSTRAINT account_notices_kind_check;
ALTER TABLE auth.account_notices ADD CONSTRAINT account_notices_kind_check
  CHECK (kind IN ('member_locked', 'owner_recovered', 'recovery_email_set', 'recovery_channel_set',
                  'account_activated', 'new_browser', 'password_locked', 'password_changed',
                  'email_cleared', 'pin_setup_resumed', 'issued_paper_rejected',
                  'owner_transfer_initiated', 'owner_transfer_requested', 'owner_transfer_cancelled', 'owner_transferred'));

-- ---------------------------------------------------------------------------------------------
-- 3. Protect pending nominee from admin account/role takeover while transfer is pending
-- ---------------------------------------------------------------------------------------------

-- Restated from 0039_people_and_setup.sql:97-114 (+ companies lock first to prevent deadlocks,
-- + pending owner-transfer nominee guard).
CREATE OR REPLACE FUNCTION app._guard_person(p_company uuid, p_user_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_role uuid;
  BEGIN
    PERFORM 1 FROM public.companies WHERE id = p_company FOR UPDATE;
    SELECT m.role_id INTO v_role FROM public.memberships m
     WHERE m.company_id = p_company AND m.user_id = p_user_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT app._covers_role(p_company, v_role) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.owner_transfers ot
       WHERE ot.company_id = p_company AND ot.to_user_id = p_user_id
         AND ot.status = 'pending' AND ot.expires_at > now()
    ) THEN
      IF app.is_owner() THEN
        RAISE EXCEPTION 'owner_transfer_pending';
      END IF;
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN v_role;
  END
  $$;

ALTER FUNCTION app._guard_person(uuid, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._guard_person(uuid, uuid) FROM PUBLIC;

-- Restated from 0791_enrol_short_code.sql:18-61 (+ pending owner-transfer nominee guard).
CREATE OR REPLACE FUNCTION app.create_enrolment(
  p_for_user_id uuid,
  p_is_shop boolean,
  p_label text,
  p_code_hash text,
  p_short_code_hash text
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app._require_user_admin();
    v_shop boolean;
    v_role uuid;
    v_id uuid;
    v_short text;
  BEGIN
    IF p_is_shop IS NULL OR p_label IS NULL OR btrim(p_label) = '' OR length(p_label) > 60
       OR p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$'
       OR (p_short_code_hash IS NOT NULL AND p_short_code_hash !~ '^[0-9a-f]{64}$') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT u.is_shop_account, m.role_id INTO v_shop, v_role
      FROM public.memberships m JOIN public.users u ON u.id = m.user_id
     WHERE m.company_id = v_company AND m.user_id = p_for_user_id AND m.active AND u.active;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT app._covers_role(v_company, v_role) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.owner_transfers ot
       WHERE ot.company_id = v_company AND ot.to_user_id = p_for_user_id
         AND ot.status = 'pending' AND ot.expires_at > now()
    ) THEN
      IF app.is_owner() THEN
        RAISE EXCEPTION 'owner_transfer_pending';
      END IF;
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    PERFORM app._refuse_other_company(v_company, p_for_user_id);
    IF v_shop IS DISTINCT FROM p_is_shop THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT CASE WHEN c.install_app THEN p_short_code_hash ELSE NULL END INTO v_short
      FROM public.companies c WHERE c.id = v_company;
    INSERT INTO auth.enrolments (company_id, code_hash, short_code_hash, for_user_id, is_shop, device_label, created_by, expires_at)
      VALUES (v_company, p_code_hash, v_short, p_for_user_id, p_is_shop, btrim(p_label), app.current_user_id(), now() + interval '10 minutes')
      RETURNING id INTO v_id;
    PERFORM auth._event(v_company, p_for_user_id, NULL, 'enrolment_created', app.current_user_id());
    RETURN v_id;
  END
  $$;

ALTER FUNCTION app.create_enrolment(uuid, boolean, text, text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.create_enrolment(uuid, boolean, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.create_enrolment(uuid, boolean, text, text, text) TO app_user;

-- Restated from 0194_email_and_reset.sql:620-635 (+ owner transfer notice kinds visible to recipient).
CREATE OR REPLACE FUNCTION app.my_notices()
  RETURNS TABLE (id uuid, kind text, subject_user_id uuid, subject_name text, lock_minutes integer,
                 created_at timestamptz, is_read boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT n.id, n.kind, n.subject_user_id, u.display_name, n.lock_minutes, n.created_at, n.read_at IS NOT NULL
      FROM auth.account_notices n
      JOIN public.users u ON u.id = n.subject_user_id
     WHERE n.company_id = app.current_company_id()
       AND n.user_id = app.current_user_id()
       AND (auth._is_admin(n.company_id, n.user_id)
            OR n.subject_user_id = n.user_id
            OR n.kind IN ('owner_transfer_initiated', 'owner_transfer_requested', 'owner_transfer_cancelled', 'owner_transferred'))
       AND n.created_at > now() - interval '60 days'
     ORDER BY n.created_at DESC, n.id
     LIMIT 30
  $$;

ALTER FUNCTION app.my_notices() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.my_notices() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_notices() TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 4. Owner transfer API functions
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.get_owner_transfer()
  RETURNS TABLE (
    id uuid,
    from_user_id uuid,
    from_name text,
    to_user_id uuid,
    to_name text,
    demote_role_id uuid,
    demote_role_name text,
    created_at timestamptz,
    expires_at timestamptz,
    can_confirm boolean,
    can_cancel boolean
  )
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_user uuid := app.current_user_id();
    v_owner boolean;
  BEGIN
    PERFORM app.require_member();
    IF EXISTS (SELECT 1 FROM public.users u WHERE u.id = v_user AND u.is_shop_account) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    v_owner := app.is_owner();
    RETURN QUERY
      SELECT ot.id,
             ot.from_user_id,
             fu.display_name,
             ot.to_user_id,
             tu.display_name,
             ot.demote_role_id,
             dr.name,
             ot.created_at,
             ot.expires_at,
             (ot.to_user_id = v_user),
             (v_owner AND ot.from_user_id = v_user)
        FROM public.owner_transfers ot
        JOIN public.users fu ON fu.id = ot.from_user_id
        JOIN public.users tu ON tu.id = ot.to_user_id
        JOIN public.company_roles dr ON dr.company_id = ot.company_id AND dr.id = ot.demote_role_id
       WHERE ot.company_id = v_company
         AND ot.status = 'pending'
         AND ot.expires_at > now()
         AND (v_owner OR ot.to_user_id = v_user)
       LIMIT 1;
  END
  $$;

CREATE FUNCTION app._check_owner_transfer_nominee(p_company uuid, p_to_user_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_to_m_active boolean;
    v_to_u_active boolean;
    v_to_shop boolean;
    v_to_has_pin boolean;
    v_to_has_route boolean;
  BEGIN
    SELECT m.active, u.active, u.is_shop_account, (c.pin_hash IS NOT NULL),
           (c.email IS NOT NULL AND c.email_verified_at IS NOT NULL)
      INTO v_to_m_active, v_to_u_active, v_to_shop, v_to_has_pin, v_to_has_route
      FROM public.memberships m
      JOIN public.users u ON u.id = m.user_id
      LEFT JOIN auth.credentials c ON c.user_id = m.user_id
     WHERE m.company_id = p_company AND m.user_id = p_to_user_id
       FOR UPDATE OF m;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT v_to_m_active OR NOT v_to_u_active OR v_to_shop THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF NOT coalesce(v_to_has_pin, false) THEN
      RAISE EXCEPTION 'nominee_no_pin';
    END IF;
    -- Lead 2026-12-03: an owner must be able to recover his account, so the nominee needs a verified
    -- e-mail on his credentials before he can be asked or can accept (live has no SMS provider: a phone
    -- alone lets nobody recover today).
    IF NOT coalesce(v_to_has_route, false) THEN
      RAISE EXCEPTION 'nominee_no_recovery';
    END IF;
    -- Refuse if someone else reset the nominee's PIN or issued a credential sheet within the last 7 days
    -- (self PIN setup/change records kind = 'pin_set' and does not trigger this guard).
    IF EXISTS (
      SELECT 1
        FROM auth.events e
       WHERE e.company_id = p_company
         AND e.user_id = p_to_user_id
         AND e.at > now() - interval '7 days'
         AND (
           (e.kind = 'pin_reset' AND e.by_user_id IS DISTINCT FROM p_to_user_id)
           OR (e.kind = 'credentials_issued' AND e.by_user_id IS DISTINCT FROM p_to_user_id)
         )
    ) THEN
      RAISE EXCEPTION 'nominee_pin_reset';
    END IF;
  END
  $$;

ALTER FUNCTION app._check_owner_transfer_nominee(uuid, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._check_owner_transfer_nominee(uuid, uuid) FROM PUBLIC;

CREATE FUNCTION app.request_owner_transfer(p_to_user_id uuid, p_demote_role_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.require_owner();
    v_owner uuid := app.current_user_id();
    v_demote_owner boolean;
    v_demote_draft boolean;
    v_demote_active boolean;
    v_id uuid;
  BEGIN
    IF p_to_user_id IS NULL OR p_demote_role_id IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    PERFORM 1 FROM public.companies WHERE id = v_company FOR UPDATE;
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;

    UPDATE public.owner_transfers
       SET status = 'expired',
           decided_at = now()
     WHERE company_id = v_company
       AND status = 'pending'
       AND expires_at <= now();

    IF EXISTS (
      SELECT 1 FROM public.owner_transfers ot
       WHERE ot.company_id = v_company AND ot.status = 'pending'
    ) THEN
      RAISE EXCEPTION 'owner_transfer_pending';
    END IF;

    IF p_to_user_id = v_owner THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    PERFORM app._check_owner_transfer_nominee(v_company, p_to_user_id);

    SELECT r.is_owner, r.draft_only, r.active
      INTO v_demote_owner, v_demote_draft, v_demote_active
      FROM public.company_roles r
     WHERE r.company_id = v_company AND r.id = p_demote_role_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_demote_owner THEN
      RAISE EXCEPTION 'owner_role_not_assignable';
    END IF;
    IF v_demote_draft THEN
      RAISE EXCEPTION 'draft_only_role';
    END IF;
    IF NOT v_demote_active THEN
      RAISE EXCEPTION 'role_inactive';
    END IF;

    INSERT INTO public.owner_transfers (company_id, from_user_id, to_user_id, demote_role_id)
      VALUES (v_company, v_owner, p_to_user_id, p_demote_role_id)
      RETURNING id INTO v_id;

    PERFORM auth._event_by(v_company, p_to_user_id, NULL, 'owner_transfer_requested', p_demote_role_id);
    -- Notify nominee to confirm, and notify the current owner immediately as a tamper alarm.
    INSERT INTO auth.account_notices (company_id, user_id, kind, subject_user_id)
      VALUES
        (v_company, p_to_user_id, 'owner_transfer_requested', v_owner),
        (v_company, v_owner,      'owner_transfer_initiated', p_to_user_id);

    RETURN v_id;
  END
  $$;

CREATE FUNCTION app.cancel_owner_transfer(p_transfer_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.require_owner();
    v_owner uuid := app.current_user_id();
    v_t public.owner_transfers%ROWTYPE;
  BEGIN
    IF p_transfer_id IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    PERFORM 1 FROM public.companies WHERE id = v_company FOR UPDATE;
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;

    SELECT * INTO v_t FROM public.owner_transfers ot
     WHERE ot.company_id = v_company AND ot.id = p_transfer_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_t.status <> 'pending' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF v_t.expires_at <= now() THEN
      RAISE EXCEPTION 'owner_transfer_expired';
    END IF;

    UPDATE public.owner_transfers
       SET status = 'cancelled',
           decided_at = now(),
           decided_by = v_owner
     WHERE id = v_t.id;

    PERFORM auth._event_by(v_company, v_t.to_user_id, NULL, 'owner_transfer_cancelled', NULL);
    INSERT INTO auth.account_notices (company_id, user_id, kind, subject_user_id)
      VALUES (v_company, v_t.to_user_id, 'owner_transfer_cancelled', v_owner);
  END
  $$;

CREATE FUNCTION app.confirm_owner_transfer(p_transfer_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_user uuid := app.current_user_id();
    v_t public.owner_transfers%ROWTYPE;
    v_owner_role uuid;
    v_from_role uuid;
    v_from_active boolean;
    v_from_user_active boolean;
    v_demote_owner boolean;
    v_demote_draft boolean;
    v_demote_active boolean;
  BEGIN
    PERFORM app.require_member();
    IF EXISTS (SELECT 1 FROM public.users u WHERE u.id = v_user AND u.is_shop_account) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_transfer_id IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    PERFORM 1 FROM public.companies WHERE id = v_company FOR UPDATE;

    SELECT * INTO v_t FROM public.owner_transfers ot
     WHERE ot.company_id = v_company AND ot.id = p_transfer_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_t.to_user_id <> v_user THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF v_t.status <> 'pending' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF v_t.expires_at <= now() THEN
      RAISE EXCEPTION 'owner_transfer_expired';
    END IF;

    -- Lock both memberships in deterministic user_id order.
    PERFORM 1
      FROM public.memberships m
     WHERE m.company_id = v_company AND m.user_id IN (v_t.from_user_id, v_t.to_user_id)
     ORDER BY m.user_id
       FOR UPDATE;

    SELECT r.id INTO v_owner_role
      FROM public.company_roles r
     WHERE r.company_id = v_company AND r.is_owner AND r.active;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;

    SELECT m.role_id, m.active, u.active
      INTO v_from_role, v_from_active, v_from_user_active
      FROM public.memberships m
      JOIN public.users u ON u.id = m.user_id
     WHERE m.company_id = v_company AND m.user_id = v_t.from_user_id;
    IF NOT FOUND OR v_from_role <> v_owner_role OR NOT v_from_active OR NOT v_from_user_active THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;

    PERFORM app._check_owner_transfer_nominee(v_company, v_t.to_user_id);

    SELECT r.is_owner, r.draft_only, r.active
      INTO v_demote_owner, v_demote_draft, v_demote_active
      FROM public.company_roles r
     WHERE r.company_id = v_company AND r.id = v_t.demote_role_id;
    IF NOT FOUND OR NOT v_demote_active THEN
      RAISE EXCEPTION 'role_inactive';
    END IF;
    IF v_demote_owner THEN
      RAISE EXCEPTION 'owner_role_not_assignable';
    END IF;
    IF v_demote_draft THEN
      RAISE EXCEPTION 'draft_only_role';
    END IF;

    UPDATE public.owner_transfers
       SET status = 'confirmed',
           decided_at = now(),
           decided_by = v_user
     WHERE id = v_t.id;

    -- Single atomic statement: 1 owner before, 1 owner after, 0 window with 0 or 2 owners.
    UPDATE public.memberships
       SET role_id = CASE
             WHEN user_id = v_t.from_user_id THEN v_t.demote_role_id
             WHEN user_id = v_t.to_user_id   THEN v_owner_role
           END
     WHERE company_id = v_company
       AND user_id IN (v_t.from_user_id, v_t.to_user_id);

    -- Drop any sliding step-up renewal on the demoted owner's open sessions.
    UPDATE auth.sessions s
       SET step_up_renewed_at = NULL
     WHERE s.company_id = v_company
       AND s.user_id = v_t.from_user_id
       AND s.revoked_at IS NULL
       AND s.step_up_renewed_at IS NOT NULL;

    PERFORM auth._event_by(v_company, v_t.to_user_id, NULL, 'owner_transferred', v_owner_role);
    PERFORM auth._event_by(v_company, v_t.from_user_id, NULL, 'role_assigned', v_t.demote_role_id);
    PERFORM auth._notify_admins(v_company, v_t.to_user_id, 'owner_transferred', NULL);
    IF NOT auth._is_admin(v_company, v_t.from_user_id) THEN
      INSERT INTO auth.account_notices (company_id, user_id, kind, subject_user_id)
        VALUES (v_company, v_t.from_user_id, 'owner_transferred', v_t.to_user_id);
    END IF;
  END
  $$;

ALTER FUNCTION app.get_owner_transfer() OWNER TO app_owner;
ALTER FUNCTION app.request_owner_transfer(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.cancel_owner_transfer(uuid) OWNER TO app_owner;
ALTER FUNCTION app.confirm_owner_transfer(uuid) OWNER TO app_owner;

REVOKE ALL ON FUNCTION app.get_owner_transfer() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.request_owner_transfer(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.cancel_owner_transfer(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.confirm_owner_transfer(uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.get_owner_transfer() TO app_user;
GRANT EXECUTE ON FUNCTION app.request_owner_transfer(uuid, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.cancel_owner_transfer(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.confirm_owner_transfer(uuid) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 5. Security e-mail to the owner who gives up the company (lead 2026-12-03)
-- ---------------------------------------------------------------------------------------------
-- Called by the API right after a successful request (caller = that owner) or confirm (caller = the
-- new owner). Returns the giving owner's verified e-mail once per event and transfer (NULL otherwise:
-- wrong caller, wrong state, more than 10 minutes later, already sent, or no verified e-mail). The
-- address goes to the mail provider only; it is never returned to the browser.
CREATE FUNCTION app.owner_transfer_mail_to(p_transfer_id uuid, p_event text) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_user uuid := app.current_user_id();
    v_from uuid;
    v_email text;
  BEGIN
    PERFORM app.require_member();
    IF p_transfer_id IS NULL OR p_event IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_event = 'requested' THEN
      UPDATE public.owner_transfers ot
         SET requested_mailed_at = now()
       WHERE ot.company_id = v_company AND ot.id = p_transfer_id
         AND ot.from_user_id = v_user
         AND ot.requested_mailed_at IS NULL
         AND ot.created_at > now() - interval '10 minutes'
      RETURNING ot.from_user_id INTO v_from;
    ELSIF p_event = 'transferred' THEN
      UPDATE public.owner_transfers ot
         SET transferred_mailed_at = now()
       WHERE ot.company_id = v_company AND ot.id = p_transfer_id
         AND ot.status = 'confirmed'
         AND ot.to_user_id = v_user AND ot.decided_by = v_user
         AND ot.transferred_mailed_at IS NULL
         AND ot.decided_at > now() - interval '10 minutes'
      RETURNING ot.from_user_id INTO v_from;
    ELSE
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_from IS NULL THEN
      RETURN NULL;
    END IF;
    SELECT c.email INTO v_email
      FROM auth.credentials c
     WHERE c.user_id = v_from AND c.email IS NOT NULL AND c.email_verified_at IS NOT NULL;
    RETURN v_email;
  END
  $$;

ALTER FUNCTION app.owner_transfer_mail_to(uuid, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.owner_transfer_mail_to(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.owner_transfer_mail_to(uuid, text) TO app_user;
