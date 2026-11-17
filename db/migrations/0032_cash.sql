-- 0032: cash register ledger and manual bank balance (Plan 3 Task 11, design D3, spec §6.13).
-- The plan calls this file 0029; the lead fixed the number at 0032 (0027, 0030 and 0031 are review
-- fixes).
--
-- 1. cash_registers (a cash box: name, optional photo, active). Created with
--    app.create_cash_register (cash.manage).
-- 2. cash_movements: the cash ledger, APPEND-ONLY for every role (app_owner included): no UPDATE, no
--    DELETE, no TRUNCATE (immutable_row). amount_centimes is signed and never 0 (+ in, - out).
--    Kinds: opening, payment_in, payment_out, expense, to_bank, from_bank, count_adjustment, reversal.
--    Written ONLY by app._post_cash (internal, not granted): it locks the register row, so two
--    writers on one register queue up; a balance that would go below 0 -> insufficient_cash.
--    source_type / source_id say which document wrote the row (manual moves: 'manual', NULL).
--    The register lock is LAST in the lock order (document row -> date guard / counter ->
--    item_costs -> stock_levels -> cash register).
-- 3. View cash_register_balances (security_invoker): register_id, balance_centimes.
-- 4. bank_balance_entries: the manual bank balance of phase 1a. The current balance is the entry
--    with the newest as_of (ties: the last typed). Append-only (immutable_row). No bank import /
--    matching here (bank plan).
-- 5. Functions (cash.manage): app.post_cash_movement (kinds opening — once per register,
--    already_decided —, to_bank, from_bank; amount typed positive, invalid_amount otherwise; date
--    not in the future, invalid_date), app.count_cash (returns counted - balance and writes it as a
--    count_adjustment when not 0), app.set_bank_balance. cash.view: app.cash_position() =
--    (sum of every register's balance, the current bank balance, its date).
-- 6. Permissions cash.view (admin, office) and cash.manage (admin); policies cash.view; audit on
--    the three tables.
--
-- Error codes: invalid_event, invalid_amount, invalid_date, not_found, already_decided,
-- insufficient_cash, forbidden_role, immutable_row.

-- ---------------------------------------------------------------------------------------------
-- 1. Permissions and templates
-- ---------------------------------------------------------------------------------------------

INSERT INTO public.permissions (code, requires, shop_safe) VALUES
  ('cash.view',   '{}', false),
  ('cash.manage', '{cash.view}', false);

-- Cash box control sits on admin; office sees the balance [DECISIONS 2026-11-17 defaults].
INSERT INTO public.template_role_permissions (template_key, permission_code) VALUES
  ('admin',  'cash.view'),
  ('admin',  'cash.manage'),
  ('office', 'cash.view');

-- ---------------------------------------------------------------------------------------------
-- 2. Generic append-only guard
-- ---------------------------------------------------------------------------------------------

-- BEFORE UPDATE OR DELETE (and a statement trigger for TRUNCATE). TG_ARGV = the columns an UPDATE
-- may change (none: the row is written once). Fires for every role, app_owner included.
CREATE FUNCTION app.tg_append_only() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_allowed text[] := '{}';
    i integer;
  BEGIN
    IF TG_LEVEL = 'STATEMENT' OR TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    FOR i IN 0 .. TG_NARGS - 1 LOOP
      v_allowed := v_allowed || TG_ARGV[i];
    END LOOP;
    IF (to_jsonb(NEW) - v_allowed) IS DISTINCT FROM (to_jsonb(OLD) - v_allowed) THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_append_only() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_append_only() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 3. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.cash_registers (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies (id),
  name       text NOT NULL CHECK (btrim(name) <> ''),
  photo_path text CHECK (photo_path IS NULL OR btrim(photo_path) <> ''),
  active     boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);

CREATE TABLE public.cash_movements (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq             bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  register_id     uuid NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('opening', 'payment_in', 'payment_out', 'expense', 'to_bank', 'from_bank',
                                                'count_adjustment', 'reversal')),
  amount_centimes bigint NOT NULL CHECK (amount_centimes <> 0),
  occurred_on     date NOT NULL,
  source_type     text NOT NULL CHECK (source_type ~ '^[a-z0-9_]{1,40}$'),
  source_id       uuid,
  note            text CHECK (note IS NULL OR btrim(note) <> ''),
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  -- Direction of each kind (count_adjustment and reversal go either way).
  CHECK (CASE kind
           WHEN 'opening' THEN amount_centimes > 0
           WHEN 'payment_in' THEN amount_centimes > 0
           WHEN 'from_bank' THEN amount_centimes > 0
           WHEN 'payment_out' THEN amount_centimes < 0
           WHEN 'expense' THEN amount_centimes < 0
           WHEN 'to_bank' THEN amount_centimes < 0
           ELSE true
         END),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, register_id) REFERENCES public.cash_registers (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX cash_movements_register_idx ON public.cash_movements (company_id, register_id, seq);
CREATE UNIQUE INDEX cash_movements_opening_uq ON public.cash_movements (register_id) WHERE kind = 'opening';

CREATE TABLE public.bank_balance_entries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  as_of           date NOT NULL,
  amount_centimes bigint NOT NULL,
  note            text CHECK (note IS NULL OR btrim(note) <> ''),
  entered_by      uuid NOT NULL,
  entered_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, entered_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX bank_balance_entries_idx ON public.bank_balance_entries (company_id, as_of DESC, entered_at DESC);

ALTER TABLE public.cash_registers OWNER TO app_owner;
ALTER TABLE public.cash_movements OWNER TO app_owner;
ALTER TABLE public.bank_balance_entries OWNER TO app_owner;

CREATE TRIGGER cash_movements_immutable BEFORE UPDATE OR DELETE ON public.cash_movements
  FOR EACH ROW EXECUTE FUNCTION app.tg_append_only();
CREATE TRIGGER cash_movements_no_truncate BEFORE TRUNCATE ON public.cash_movements
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_append_only();
CREATE TRIGGER bank_balance_entries_immutable BEFORE UPDATE OR DELETE ON public.bank_balance_entries
  FOR EACH ROW EXECUTE FUNCTION app.tg_append_only();
CREATE TRIGGER bank_balance_entries_no_truncate BEFORE TRUNCATE ON public.bank_balance_entries
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_append_only();

ALTER TABLE public.cash_registers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_balance_entries ENABLE ROW LEVEL SECURITY;
CREATE POLICY cash_registers_select ON public.cash_registers FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('cash.view')));
CREATE POLICY cash_movements_select ON public.cash_movements FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('cash.view')));
CREATE POLICY bank_balance_entries_select ON public.bank_balance_entries FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('cash.view')));
GRANT SELECT ON public.cash_registers, public.cash_movements, public.bank_balance_entries TO app_user;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.cash_registers
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.cash_movements
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.bank_balance_entries
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- Runs as the caller: cash_movements RLS applies (cash.view, own company). Registers without a
-- movement show 0.
CREATE VIEW public.cash_register_balances WITH (security_invoker = true) AS
  SELECT r.id AS register_id, coalesce(sum(m.amount_centimes), 0)::bigint AS balance_centimes
    FROM public.cash_registers r
    LEFT JOIN public.cash_movements m ON m.register_id = r.id
   GROUP BY r.id;
ALTER VIEW public.cash_register_balances OWNER TO app_owner;
GRANT SELECT ON public.cash_register_balances TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 4. The one writer of the cash ledger (internal, not granted)
-- ---------------------------------------------------------------------------------------------

-- Locks the register (of the current company; missing -> not_found; inactive -> invalid_event),
-- then writes one row. A balance that would go below 0 -> insufficient_cash. 0 -> invalid_amount.
CREATE FUNCTION app._post_cash(p_register_id uuid, p_kind text, p_signed_centimes bigint, p_on date,
                               p_source_type text, p_source_id uuid, p_note text DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_active boolean;
    v_balance bigint;
    v_id uuid;
  BEGIN
    IF p_signed_centimes IS NULL OR p_signed_centimes = 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_on IS NULL THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    SELECT r.active INTO v_active FROM public.cash_registers r
     WHERE r.company_id = v_company AND r.id = p_register_id
       FOR UPDATE;
    IF v_active IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT v_active THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT coalesce(sum(m.amount_centimes), 0) INTO v_balance
      FROM public.cash_movements m WHERE m.company_id = v_company AND m.register_id = p_register_id;
    IF v_balance + p_signed_centimes < 0 THEN
      RAISE EXCEPTION 'insufficient_cash';
    END IF;
    INSERT INTO public.cash_movements (company_id, register_id, kind, amount_centimes, occurred_on, source_type, source_id,
                                       note, created_by)
    VALUES (v_company, p_register_id, p_kind, p_signed_centimes, p_on, p_source_type, p_source_id,
            nullif(btrim(p_note), ''), app.current_user_id())
    RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Functions
-- ---------------------------------------------------------------------------------------------

-- cash.manage. Blank name -> invalid_event.
CREATE FUNCTION app.create_cash_register(p_name text, p_photo_path text DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('cash.manage');
    IF p_name IS NULL OR btrim(p_name) = '' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    INSERT INTO public.cash_registers (company_id, name, photo_path, created_by)
    VALUES (app.current_company_id(), btrim(p_name), nullif(btrim(p_photo_path), ''), app.current_user_id())
    RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

-- cash.manage. Kinds opening (+, once per register), to_bank (-), from_bank (+); the amount is typed
-- positive. Unknown kind -> invalid_event; amount NULL or <= 0 -> invalid_amount; date NULL or in the
-- future -> invalid_date; a second opening -> already_decided.
CREATE FUNCTION app.post_cash_movement(p_register_id uuid, p_kind text, p_amount_centimes bigint, p_occurred_on date,
                                       p_note text DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('cash.manage');
    v_company := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.cash_registers r WHERE r.company_id = v_company AND r.id = p_register_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_kind IS NULL OR p_kind NOT IN ('opening', 'to_bank', 'from_bank') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_amount_centimes IS NULL OR p_amount_centimes <= 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_occurred_on IS NULL OR p_occurred_on > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF p_kind = 'opening' THEN
      -- Under the register lock (taken by _post_cash) a second opening cannot slip in; the unique
      -- index is the backstop.
      PERFORM 1 FROM public.cash_registers r WHERE r.company_id = v_company AND r.id = p_register_id FOR UPDATE;
      IF EXISTS (SELECT 1 FROM public.cash_movements m
                  WHERE m.company_id = v_company AND m.register_id = p_register_id AND m.kind = 'opening') THEN
        RAISE EXCEPTION 'already_decided';
      END IF;
    END IF;
    RETURN app._post_cash(p_register_id, p_kind,
                          CASE WHEN p_kind = 'to_bank' THEN -p_amount_centimes ELSE p_amount_centimes END,
                          p_occurred_on, 'manual', NULL, p_note);
  END
  $$;

-- cash.manage. Counted cash of a register (>= 0, invalid_amount otherwise). Returns counted -
-- balance; when not 0, writes it as a count_adjustment dated today. The register is locked first,
-- so the balance cannot move between the read and the write.
CREATE FUNCTION app.count_cash(p_register_id uuid, p_counted_centimes bigint) RETURNS bigint
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_balance bigint;
    v_diff bigint;
  BEGIN
    PERFORM app.require_permission('cash.manage');
    v_company := app.current_company_id();
    PERFORM 1 FROM public.cash_registers r WHERE r.company_id = v_company AND r.id = p_register_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_counted_centimes IS NULL OR p_counted_centimes < 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    SELECT coalesce(sum(m.amount_centimes), 0) INTO v_balance
      FROM public.cash_movements m WHERE m.company_id = v_company AND m.register_id = p_register_id;
    v_diff := p_counted_centimes - v_balance;
    IF v_diff <> 0 THEN
      PERFORM app._post_cash(p_register_id, 'count_adjustment', v_diff, app.today(), 'cash_count', NULL);
    END IF;
    RETURN v_diff;
  END
  $$;

-- cash.manage. The bank balance read from the bank (may be negative: overdraft). Date NULL or in
-- the future -> invalid_date; amount NULL -> invalid_amount.
CREATE FUNCTION app.set_bank_balance(p_as_of date, p_amount_centimes bigint) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('cash.manage');
    IF p_as_of IS NULL OR p_as_of > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF p_amount_centimes IS NULL THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    INSERT INTO public.bank_balance_entries (company_id, as_of, amount_centimes, entered_by)
    VALUES (app.current_company_id(), p_as_of, p_amount_centimes, app.current_user_id())
    RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

-- cash.view. Cash in every register (active or not) and the current manual bank balance (NULL when
-- none was ever typed).
CREATE FUNCTION app.cash_position() RETURNS TABLE (cash_centimes bigint, bank_centimes bigint, bank_as_of date)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('cash.view');
    v_company := app.current_company_id();
    RETURN QUERY
      SELECT (SELECT coalesce(sum(m.amount_centimes), 0)::bigint FROM public.cash_movements m WHERE m.company_id = v_company),
             b.amount_centimes, b.as_of
        FROM (SELECT 1) one
        LEFT JOIN LATERAL (SELECT e.amount_centimes, e.as_of FROM public.bank_balance_entries e
                            WHERE e.company_id = v_company
                            ORDER BY e.as_of DESC, e.entered_at DESC, e.id DESC LIMIT 1) b ON true;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Owners and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app._post_cash(uuid, text, bigint, date, text, uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.create_cash_register(text, text) OWNER TO app_owner;
ALTER FUNCTION app.post_cash_movement(uuid, text, bigint, date, text) OWNER TO app_owner;
ALTER FUNCTION app.count_cash(uuid, bigint) OWNER TO app_owner;
ALTER FUNCTION app.set_bank_balance(date, bigint) OWNER TO app_owner;
ALTER FUNCTION app.cash_position() OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app._post_cash(uuid, text, bigint, date, text, uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.create_cash_register(text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.post_cash_movement(uuid, text, bigint, date, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.count_cash(uuid, bigint) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_bank_balance(date, bigint) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.cash_position() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.create_cash_register(text, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.post_cash_movement(uuid, text, bigint, date, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.count_cash(uuid, bigint) TO app_user;
GRANT EXECUTE ON FUNCTION app.set_bank_balance(date, bigint) TO app_user;
GRANT EXECUTE ON FUNCTION app.cash_position() TO app_user;
