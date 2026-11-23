-- Historical authors of copied business documents are anonymous IDs, never users or seats.
-- Ordinary companies retain a real membership FK for every historical author. Authentication,
-- row-level security, role assignments and the membership table itself keep their original FKs.
CREATE TABLE app.test_companies (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE app.company_record_actors (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  member_id uuid,
  test_company_id uuid GENERATED ALWAYS AS (CASE WHEN member_id IS NULL THEN company_id END) STORED
    REFERENCES app.test_companies(company_id) ON DELETE CASCADE,
  PRIMARY KEY (company_id, user_id),
  CHECK (member_id IS NULL OR member_id = user_id),
  FOREIGN KEY (company_id, member_id) REFERENCES public.memberships(company_id, user_id) ON DELETE CASCADE
);
ALTER TABLE app.test_companies OWNER TO app_owner;
ALTER TABLE app.company_record_actors OWNER TO app_owner;
REVOKE ALL ON app.test_companies, app.company_record_actors FROM PUBLIC, app_user, app_auth, app_staff;

-- Cover members created concurrently with the backfill and trigger installation.
LOCK TABLE public.memberships IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO app.company_record_actors(company_id, user_id, member_id)
  SELECT company_id, user_id, user_id FROM public.memberships;

CREATE FUNCTION app.register_record_actor() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  INSERT INTO app.company_record_actors(company_id, user_id, member_id) VALUES (NEW.company_id, NEW.user_id, NEW.user_id);
  RETURN NEW;
END $$;
ALTER FUNCTION app.register_record_actor() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.register_record_actor() FROM PUBLIC;
CREATE TRIGGER register_record_actor AFTER INSERT ON public.memberships FOR EACH ROW EXECUTE FUNCTION app.register_record_actor();

-- Change historical attribution only. A salesperson assigned to a customer, an employee's login,
-- followers, notification recipients, access policies, devices and sessions must still be real members.
DO $$
DECLARE f record;
BEGIN
  FOR f IN
    SELECT c.conrelid::regclass AS relation, c.conname, pg_get_constraintdef(c.oid) AS definition
      FROM pg_constraint c
      JOIN pg_class t ON t.oid=c.conrelid
      JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=c.conkey[2]
     WHERE c.contype='f' AND c.confrelid='public.memberships'::regclass AND t.relnamespace='public'::regnamespace
       AND t.relname NOT IN ('chantier_members','enrolled_devices','voice_chat_sessions','import_jobs','ledger_activations','ledger_period_events')
       AND (a.attname LIKE '%\_by' ESCAPE '\' OR a.attname='by' OR
            (t.relname,a.attname) IN (('drive_documents','owner_id'),('record_notes','author_user_id'),('record_activities','assigned_user_id'),
               ('quotes','salesperson_user_id'),('sales_orders','salesperson_user_id'),('inbox_items','sender_user_id')))
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I, ADD CONSTRAINT %I %s', f.relation, f.conname, f.conname,
      regexp_replace(f.definition, 'REFERENCES (public\.)?memberships\(', 'REFERENCES app.company_record_actors('));
  END LOOP;
END $$;

-- Protect the outbound switches even after the operator adds test logins or renames the copy.
CREATE FUNCTION app.guard_test_company_settings() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE tenant uuid;
BEGIN
  IF TG_TABLE_NAME = 'companies' THEN tenant := NEW.id; ELSE tenant := NEW.company_id; END IF;
  IF EXISTS (SELECT FROM app.test_companies WHERE company_id=tenant) THEN
    IF TG_TABLE_NAME='ledger_settings' THEN
      IF NEW.live THEN RAISE EXCEPTION 'test_company_ledger_disabled'; END IF;
    ELSIF TG_TABLE_NAME='mail_settings' THEN
      IF NEW.master_on OR NEW.c1_on OR NEW.c2_on OR NEW.c3_on OR NEW.i1_on OR NEW.m1_on OR NEW.m2_on
        THEN RAISE EXCEPTION 'test_company_delivery_disabled'; END IF;
    ELSIF NEW.ai_connectors_allowed OR NEW.voice_chat OR NEW.voice_names OR NEW.voice_listening THEN
      RAISE EXCEPTION 'test_company_connectors_disabled';
    END IF;
  END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION app.guard_test_company_settings() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.guard_test_company_settings() FROM PUBLIC;
CREATE TRIGGER test_company_settings BEFORE UPDATE OF ai_connectors_allowed, voice_chat, voice_names, voice_listening ON public.companies
  FOR EACH ROW EXECUTE FUNCTION app.guard_test_company_settings();
CREATE TRIGGER test_company_settings BEFORE INSERT OR UPDATE ON public.mail_settings
  FOR EACH ROW EXECUTE FUNCTION app.guard_test_company_settings();
CREATE TRIGGER test_company_settings BEFORE INSERT OR UPDATE OF live ON public.ledger_settings
  FOR EACH ROW EXECUTE FUNCTION app.guard_test_company_settings();

-- Prepaid production packs and plan defaults cannot raise a clone's budget.
CREATE OR REPLACE FUNCTION app._ai_limit(p_company uuid) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
    SELECT CASE WHEN EXISTS (SELECT FROM app.test_companies WHERE company_id=p_company)
      THEN coalesce(b.monthly_limit_micro_usd,0)
      ELSE coalesce(b.monthly_limit_micro_usd,t.monthly_ai_budget_micro_usd)
        + app._plan_extra_ai_packs(p_company)::bigint * t.extra_pack_budget_micro_usd END
    FROM public.companies c JOIN public.plan_tiers t ON t.code=c.plan_tier
    LEFT JOIN public.ai_budgets b ON b.company_id=c.id WHERE c.id=p_company
  $$;

-- Shared gate for e-mail verification and forgotten-password delivery.
CREATE OR REPLACE FUNCTION auth._company_code_cap(p_company uuid, p_user uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT EXISTS (SELECT FROM app.test_companies WHERE company_id=p_company) OR auth._company_code_cap(p_company)
       AND (EXISTS (SELECT 1 FROM auth.recoveries r WHERE r.user_id = p_user AND r.purpose = 'password'
                      AND r.created_at > now() - interval '1 day')
            OR EXISTS (SELECT 1 FROM auth.events e WHERE e.user_id = p_user AND e.kind = 'recovery_email_code'
                         AND e.at > now() - interval '1 day'))
  $$;

-- SMS and e-mail account recovery return the same generic result as an unknown contact.
CREATE OR REPLACE FUNCTION auth._owner_by_contact(p_contact text, p_sms_on boolean)
  RETURNS TABLE (user_id uuid, company_id uuid, channel text, destination text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT c.user_id, m.company_id,
           CASE WHEN p_sms_on AND c.recovery_channel = 'sms' THEN 'sms' ELSE 'email' END,
           CASE WHEN p_sms_on AND c.recovery_channel = 'sms' THEN c.phone_e164 ELSE c.email END
      FROM auth.credentials c
      JOIN public.users u ON u.id = c.user_id
      JOIN public.memberships m ON m.user_id = u.id
      JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
     WHERE ((p_sms_on AND c.recovery_channel = 'sms' AND c.phone_e164 = p_contact)
            OR ((c.recovery_channel = 'email' OR NOT p_sms_on) AND c.email = p_contact AND c.email_verified_at IS NOT NULL))
       AND u.active AND NOT u.is_shop_account
       AND m.active AND r.active AND r.is_owner
       AND NOT EXISTS (SELECT FROM app.test_companies t WHERE t.company_id=m.company_id)
       AND app._seat_activated(m.company_id, c.user_id)
     ORDER BY m.created_at, m.company_id
     LIMIT 1
  $$;

-- A copied task still has a visible historical assignee, without a user account.
CREATE OR REPLACE FUNCTION app.record_activities(p_type app.chatter_record_type, p_id uuid)
  RETURNS TABLE (id uuid, activity_type_id uuid, type_key text, type_name text, type_icon text, summary text, note text,
                 due_date date, due_state text, assigned_user_id uuid, assigned_name text, created_by uuid, created_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.chatter_require(p_type, p_id, false);
    RETURN QUERY
      SELECT a.id, a.activity_type_id, t.key, t.name, t.icon, a.summary, a.note, a.due_date, app._due_state(a.due_date),
             a.assigned_user_id, coalesce(u.display_name, 'Historique'), a.created_by, a.created_at
        FROM public.record_activities a
        JOIN public.activity_types t ON t.company_id = a.company_id AND t.id = a.activity_type_id
        LEFT JOIN public.users u ON u.id = a.assigned_user_id
       WHERE a.company_id = app.current_company_id() AND a.record_type = p_type AND a.record_id = p_id AND a.state = 'planned'
       ORDER BY a.due_date, a.created_at, a.id;
  END
  $$;
