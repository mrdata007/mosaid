-- 1188 (W4-7b hardening, MONEY + SECURITY - Fable review):
-- Closes verifier-identified payroll/RH & AI wall gaps and payroll ledger-check drift:
--
-- 1. `public.issued_instruments` audit masking & `audit_log_select` RLS hiding:
--    - Replaces unmasked `audit_row` on `public.issued_instruments` with conditional triggers:
--      regular cheques -> `app.audit_row()`, payroll-category cheques -> `app.audit_row_masked(...)`
--      (masking payee_name, amount_centimes, words_text, cause, given_to, cancel_reason, reject_reason).
--    - Restates `audit_log_select` policy on `public.audit_log` from `0959_payslips.sql:347` (APPLIED LAST)
--      to hide payroll-category `issued_instruments` audit rows from AI channels and non-payroll roles.
-- 2. Live print / history / leaf void / book get payroll isolation (APPLIED LAST restatements):
--    - `app._cheque_lock_paper(uuid)`                   <- `0993_live_instrument_print.sql:42`
--    - `app.instrument_live_lock_batch(uuid[])`         <- `0993_live_instrument_print.sql:440`
--    - `app.instrument_print_history(uuid)`             <- `0993_live_instrument_print.sql:187`
--    - `app.instrument_leaf_void(uuid,text,text,uuid)`  <- `0991_issued_instruments.sql:574`
--    - `app.instrument_book_get(uuid)`                  <- `0991_issued_instruments.sql:262`
-- 3. `app._ledger_checks_payroll(date)`                 <- `1035_payroll_c8_shared_hooks.sql:821`
--    Excludes `ledger_payroll_settlement_events` rows whose posted `ledger_entries` row has been
--    reversed (`reverses_id = ev.entry_id` on or before `p_as_of`) so rejected/cancelled payroll
--    cheques do not cause permanent drift on `payroll_net_due` or `payroll_advances_open`.

-- ---------------------------------------------------------------------------------------------
-- 1. Audit masking & RLS policy for payroll-category cheques
-- ---------------------------------------------------------------------------------------------
DROP TRIGGER audit_row ON public.issued_instruments;

CREATE TRIGGER audit_row_insert_regular
  AFTER INSERT ON public.issued_instruments
  FOR EACH ROW
  WHEN (NEW.non_supplier_category IS NULL
        OR NEW.non_supplier_category NOT IN ('salaires', 'cnss', 'ir', 'cimr', 'avance_personnel'))
  EXECUTE FUNCTION app.audit_row();

CREATE TRIGGER audit_row_insert_payroll
  AFTER INSERT ON public.issued_instruments
  FOR EACH ROW
  WHEN (NEW.non_supplier_category IN ('salaires', 'cnss', 'ir', 'cimr', 'avance_personnel'))
  EXECUTE FUNCTION app.audit_row_masked(
    'payee_name', 'amount_centimes', 'words_text', 'cause', 'given_to', 'cancel_reason', 'reject_reason'
  );

CREATE TRIGGER audit_row_update_regular
  AFTER UPDATE ON public.issued_instruments
  FOR EACH ROW
  WHEN ((NEW.non_supplier_category IS NULL
         OR NEW.non_supplier_category NOT IN ('salaires', 'cnss', 'ir', 'cimr', 'avance_personnel'))
        AND (OLD.non_supplier_category IS NULL
             OR OLD.non_supplier_category NOT IN ('salaires', 'cnss', 'ir', 'cimr', 'avance_personnel')))
  EXECUTE FUNCTION app.audit_row();

CREATE TRIGGER audit_row_update_payroll
  AFTER UPDATE ON public.issued_instruments
  FOR EACH ROW
  WHEN (NEW.non_supplier_category IN ('salaires', 'cnss', 'ir', 'cimr', 'avance_personnel')
        OR OLD.non_supplier_category IN ('salaires', 'cnss', 'ir', 'cimr', 'avance_personnel'))
  EXECUTE FUNCTION app.audit_row_masked(
    'payee_name', 'amount_centimes', 'words_text', 'cause', 'given_to', 'cancel_reason', 'reject_reason'
  );

CREATE FUNCTION app._audit_row_payroll_cheque_visible(p_table text, p_old jsonb, p_new jsonb) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  DECLARE
    v_cat text;
  BEGIN
    IF p_table <> 'issued_instruments' THEN
      RETURN true;
    END IF;
    v_cat := coalesce(p_new ->> 'non_supplier_category', p_old ->> 'non_supplier_category');
    IF v_cat IS NULL THEN
      RETURN true;
    END IF;
    RETURN app._cheque_payroll_allowed(v_cat, false);
  END
  $$;

-- Restated from 0959_payslips.sql:347 (APPLIED LAST definition of audit_log_select).
ALTER POLICY audit_log_select ON public.audit_log
  USING (
    company_id = (SELECT app.current_company_id())
    AND (SELECT app.has_permission('audit.view'))
    AND NOT (table_name = ANY ((SELECT app._audit_hidden_tables())::text[]))
    AND NOT (table_name = ANY ((SELECT app._audit_payroll_walled_tables())::text[]))
    AND app._audit_row_payroll_cheque_visible(table_name, old_row, new_row)
  );

-- ---------------------------------------------------------------------------------------------
-- 2. Live print / history / leaf void / book get payroll isolation
-- ---------------------------------------------------------------------------------------------

-- Restated from 0993_live_instrument_print.sql:42 (APPLIED LAST definition of app._cheque_lock_paper).
CREATE OR REPLACE FUNCTION app._cheque_lock_paper(p_id uuid) RETURNS public.issued_instruments
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,app,public,pg_temp AS $$
DECLARE c uuid:=app.current_company_id(); b uuid; i public.issued_instruments;
BEGIN
  SELECT book_id INTO b FROM public.issued_instruments WHERE (company_id,id)=(c,p_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  PERFORM id FROM public.instrument_books WHERE (company_id,id)=(c,b) FOR UPDATE;
  SELECT * INTO STRICT i FROM public.issued_instruments WHERE (company_id,id)=(c,p_id) FOR UPDATE;
  IF i.book_id<>b THEN RAISE EXCEPTION 'stale'; END IF;
  IF NOT app._cheque_payroll_allowed(i.non_supplier_category, true) THEN RAISE EXCEPTION 'forbidden_role'; END IF;
  PERFORM id FROM public.instrument_leaves WHERE (company_id,id)=(c,i.leaf_id) FOR UPDATE;
  RETURN i;
END $$;

-- Restated from 0993_live_instrument_print.sql:440 (APPLIED LAST definition of app.instrument_live_lock_batch).
CREATE OR REPLACE FUNCTION app.instrument_live_lock_batch(p_ids uuid[]) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
DECLARE c uuid:=app.current_company_id(); books uuid[]; n integer;
BEGIN
  PERFORM app._cheque_require('cheques.issue');
  PERFORM app._cheque_pin();
  IF cardinality(p_ids) NOT BETWEEN 1 AND 25 OR p_ids IS NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
  SELECT count(*),array_agg(DISTINCT book_id) INTO n,books FROM public.issued_instruments WHERE company_id=c AND id=ANY(p_ids);
  IF n<>cardinality(p_ids) THEN RAISE EXCEPTION 'not_found'; END IF;
  IF cardinality(books)<>1 THEN RAISE EXCEPTION 'invalid_event'; END IF;
  PERFORM id FROM public.instrument_books WHERE (company_id,id)=(c,books[1]) FOR UPDATE;
  PERFORM id FROM public.issued_instruments WHERE company_id=c AND book_id=books[1] AND id=ANY(p_ids) ORDER BY id FOR UPDATE;
  GET DIAGNOSTICS n=ROW_COUNT;
  IF n<>cardinality(p_ids) THEN RAISE EXCEPTION 'stale'; END IF;
  IF EXISTS (SELECT 1 FROM public.issued_instruments i
              WHERE i.company_id=c AND i.id=ANY(p_ids)
                AND NOT app._cheque_payroll_allowed(i.non_supplier_category, true)) THEN
    RAISE EXCEPTION 'forbidden_role';
  END IF;
  PERFORM d.id FROM public.supplier_invoices d WHERE d.company_id=c AND d.id IN (
    SELECT a.document_id FROM public.issued_instrument_allocations a WHERE a.company_id=c AND a.issued_instrument_id=ANY(p_ids) AND NOT a.released
  ) ORDER BY d.id FOR UPDATE;
END $$;

-- Restated from 0993_live_instrument_print.sql:187 (APPLIED LAST definition of app.instrument_print_history).
CREATE OR REPLACE FUNCTION app.instrument_print_history(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
DECLARE i public.issued_instruments;
BEGIN
  PERFORM app._cheque_require('supplier_payments.view');
  SELECT * INTO i FROM public.issued_instruments WHERE (company_id,id)=(app.current_company_id(),p_id);
  IF NOT FOUND OR NOT app._cheque_payroll_allowed(i.non_supplier_category, false) THEN RAISE EXCEPTION 'not_found'; END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('jobId',j.id,'number',l.number,'state',l.state,'answer',l.print_answer,
    'reason',l.spoiled_reason,'photoFileId',l.photo_file_id,'reprintReason',j.reprint_reason,'current',i.leaf_id=l.id)
    ORDER BY j.requested_at,j.id),'[]'::jsonb) FROM public.print_jobs j JOIN public.instrument_leaves l
    ON (l.company_id,l.id)=(j.company_id,j.leaf_id) WHERE (j.company_id,j.issued_instrument_id)=(i.company_id,i.id));
END $$;

-- Restated from 0991_issued_instruments.sql:574 (APPLIED LAST definition of app.instrument_leaf_void).
CREATE OR REPLACE FUNCTION app.instrument_leaf_void(p_id uuid,p_state text,p_reason text,p_photo_file_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
DECLARE c uuid := app.current_company_id(); old_book uuid; l public.instrument_leaves;
        reason text := nullif(btrim(p_reason),''); v_cat text;
BEGIN
  PERFORM app._cheque_require('cheques.issue');
  IF p_state IS NULL OR p_state NOT IN ('spoiled','lost') OR reason IS NULL OR char_length(reason)>500 THEN RAISE EXCEPTION 'invalid_event'; END IF;
  SELECT x.book_id INTO old_book FROM public.instrument_leaves x WHERE x.company_id=c AND x.id=p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  PERFORM b.id FROM public.instrument_books b WHERE (b.company_id,b.id)=(c,old_book) FOR UPDATE;
  SELECT x.* INTO STRICT l FROM public.instrument_leaves x WHERE (x.company_id,x.id)=(c,p_id);
  IF l.issued_instrument_id IS NOT NULL THEN
    SELECT i.non_supplier_category INTO v_cat
      FROM public.issued_instruments i
     WHERE (i.company_id,i.id)=(c,l.issued_instrument_id) FOR UPDATE;
    IF NOT app._cheque_payroll_allowed(v_cat, true) THEN RAISE EXCEPTION 'forbidden_role'; END IF;
  END IF;
  SELECT x.* INTO STRICT l FROM public.instrument_leaves x WHERE (x.company_id,x.id)=(c,p_id) FOR UPDATE;
  IF l.state=p_state AND l.spoiled_reason=reason AND l.photo_file_id IS NOT DISTINCT FROM p_photo_file_id THEN RETURN; END IF;
  IF l.state NOT IN ('free','reserved') THEN RAISE EXCEPTION 'instrument_unavailable'; END IF;
  -- Match the ordinary document read gate of 0116. A colleague can supply the photo;
  -- encrypted Drive/RH files, inbox attachments and employee faces use other access rules.
  IF p_photo_file_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.files f WHERE f.company_id=c AND f.id=p_photo_file_id
      AND f.kind='document' AND f.mime IN ('image/jpeg','image/png','image/webp')
      AND (app.has_permission('purchases.view') OR app.has_permission('sales.view') OR app.has_permission('expenses.view'))) THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF l.state='reserved' THEN
    UPDATE public.issued_instruments SET leaf_id=NULL WHERE company_id=c AND id=l.issued_instrument_id AND leaf_id=l.id AND state='prepared';
    IF NOT FOUND THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  END IF;
  UPDATE public.instrument_leaves SET state=p_state,spoiled_reason=reason,spoiled_by=app.current_user_id(),spoiled_at=now(),photo_file_id=p_photo_file_id
   WHERE company_id=c AND id=p_id;
  PERFORM app._cheque_refresh_book(c,old_book);
END $$;

-- Restated from 0991_issued_instruments.sql:262 (APPLIED LAST definition of app.instrument_book_get).
CREATE OR REPLACE FUNCTION app.instrument_book_get(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
DECLARE b public.instrument_books;
BEGIN
  PERFORM app._cheque_require('supplier_payments.view');
  SELECT * INTO b FROM public.instrument_books x WHERE x.company_id=app.current_company_id() AND x.id=p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  RETURN app._cheque_book_json(b) || jsonb_build_object('createdBy',b.created_by,'createdAt',b.created_at,
    'leaves', (SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id',l.id,'number',l.number,'state',l.state,
    'issuedInstrumentId', CASE WHEN i.id IS NULL OR app._cheque_payroll_allowed(i.non_supplier_category, false) THEN l.issued_instrument_id ELSE NULL END,
    'spoiledReason',l.spoiled_reason,'spoiledBy',l.spoiled_by,'spoiledAt',l.spoiled_at,
    'photoFileId',l.photo_file_id) ORDER BY l.number COLLATE "C"),'[]')
    FROM public.instrument_leaves l
    LEFT JOIN public.issued_instruments i ON (i.company_id,i.id)=(l.company_id,l.issued_instrument_id)
    WHERE l.company_id=b.company_id AND l.book_id=b.id));
END $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Payroll ledger checks: exclude reversed settlement events (bounced/cancelled cheques)
-- ---------------------------------------------------------------------------------------------
-- Restated from 1035_payroll_c8_shared_hooks.sql:821 (APPLIED LAST definition of app._ledger_checks_payroll).
CREATE OR REPLACE FUNCTION app._ledger_checks_payroll(p_as_of date DEFAULT NULL)
  RETURNS TABLE (code text, label text, expected_centimes bigint, actual_centimes bigint, diff_centimes bigint, blocking boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_zero    uuid[] := app._ledger_zeroing_ids(app.current_company_id(), p_as_of);
    v_set     public.ledger_settings;
    v_start   date;
    v_exp     bigint;
    v_paid    bigint;
    v_act     bigint;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    IF app._payroll_ai_channel() THEN
      RETURN;
    END IF;
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company;
    IF NOT FOUND OR NOT v_set.live OR (
       NOT EXISTS (SELECT 1 FROM public.ledger_pay_run_events e WHERE e.company_id = v_company)
       AND NOT EXISTS (SELECT 1 FROM public.ledger_payroll_settlement_events se WHERE se.company_id = v_company)
    ) THEN
      RETURN;
    END IF;
    v_start := coalesce(v_set.books_start, date '0001-01-01');

    IF EXISTS (SELECT 1 FROM public.ledger_pay_run_events e WHERE e.company_id = v_company)
       OR EXISTS (SELECT 1 FROM public.ledger_payroll_settlement_events se WHERE se.company_id = v_company AND se.kind = 'wages') THEN
      SELECT coalesce(sum(coalesce((x ->> 'credit')::bigint, 0) - coalesce((x ->> 'debit')::bigint, 0)), 0) INTO v_exp
        FROM public.ledger_pay_run_events e
        CROSS JOIN LATERAL jsonb_array_elements(e.lines) x
       WHERE e.company_id = v_company AND x ->> 'key' = 'payroll_net'
         AND e.event_date >= v_start AND (p_as_of IS NULL OR e.event_date <= p_as_of);
      SELECT coalesce(sum(coalesce((x ->> 'debit')::bigint, 0) - coalesce((x ->> 'credit')::bigint, 0)), 0) INTO v_paid
        FROM public.ledger_payroll_settlement_events se
        CROSS JOIN LATERAL jsonb_array_elements(se.lines) x
       WHERE se.company_id = v_company AND x ->> 'key' = 'payroll_net'
         AND se.event_date >= v_start AND (p_as_of IS NULL OR se.event_date <= p_as_of)
         AND NOT EXISTS (
           SELECT 1
             FROM public.ledger_source_events ev
             JOIN public.ledger_entries rev
               ON rev.company_id = ev.company_id AND rev.reverses_id = ev.entry_id
            WHERE ev.company_id = se.company_id
              AND ev.source_type = 'pay_run'
              AND ev.source_id = se.source_id
              AND ev.source_event = se.source_event
              AND (p_as_of IS NULL OR rev.entry_date <= p_as_of)
         );
      v_exp := v_exp - v_paid;
      SELECT coalesce(sum(l.credit_centimes - l.debit_centimes), 0) INTO v_act
        FROM public.ledger_lines l
       WHERE l.company_id = v_company AND (p_as_of IS NULL OR (l.entry_date <= p_as_of AND l.entry_id <> ALL (v_zero)))
         AND l.account_id IN (SELECT r.account_id FROM public.ledger_account_rules r WHERE r.company_id = v_company AND r.key = 'payroll_net');
      RETURN QUERY SELECT 'payroll_net_due'::text, 'Rémunérations dues : solde = paie validée non payée'::text, v_exp, v_act, v_act - v_exp, false;
    END IF;

    IF EXISTS (SELECT 1 FROM public.ledger_payroll_settlement_events se WHERE se.company_id = v_company AND se.kind = 'advance')
       OR EXISTS (SELECT 1 FROM public.ledger_pay_run_events e CROSS JOIN LATERAL jsonb_array_elements(e.lines) x
                   WHERE e.company_id = v_company AND x ->> 'key' = 'payroll_advances') THEN
      SELECT coalesce(sum(coalesce((x ->> 'debit')::bigint, 0) - coalesce((x ->> 'credit')::bigint, 0)), 0) INTO v_exp
        FROM public.ledger_payroll_settlement_events se
        CROSS JOIN LATERAL jsonb_array_elements(se.lines) x
       WHERE se.company_id = v_company AND x ->> 'key' = 'payroll_advances'
         AND se.event_date >= v_start AND (p_as_of IS NULL OR se.event_date <= p_as_of)
         AND NOT EXISTS (
           SELECT 1
             FROM public.ledger_source_events ev
             JOIN public.ledger_entries rev
               ON rev.company_id = ev.company_id AND rev.reverses_id = ev.entry_id
            WHERE ev.company_id = se.company_id
              AND ev.source_type = 'pay_run'
              AND ev.source_id = se.source_id
              AND ev.source_event = se.source_event
              AND (p_as_of IS NULL OR rev.entry_date <= p_as_of)
         );
      SELECT coalesce(sum(coalesce((x ->> 'credit')::bigint, 0) - coalesce((x ->> 'debit')::bigint, 0)), 0) INTO v_paid
        FROM public.ledger_pay_run_events e
        CROSS JOIN LATERAL jsonb_array_elements(e.lines) x
       WHERE e.company_id = v_company AND x ->> 'key' = 'payroll_advances'
         AND e.event_date >= v_start AND (p_as_of IS NULL OR e.event_date <= p_as_of);
      v_exp := v_exp - v_paid;
      SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_act
        FROM public.ledger_lines l
       WHERE l.company_id = v_company AND (p_as_of IS NULL OR (l.entry_date <= p_as_of AND l.entry_id <> ALL (v_zero)))
         AND l.account_id IN (SELECT r.account_id FROM public.ledger_account_rules r WHERE r.company_id = v_company AND r.key = 'payroll_advances');
      RETURN QUERY SELECT 'payroll_advances_open'::text, 'Avances au personnel : solde = avances non récupérées'::text, v_exp, v_act, v_act - v_exp, false;
    END IF;
  END
  $$;

DO $$
DECLARE sig regprocedure;
BEGIN
  FOREACH sig IN ARRAY ARRAY['app._cheque_lock_paper(uuid)'::regprocedure] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', sig);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, app_user', sig);
  END LOOP;
  FOREACH sig IN ARRAY ARRAY[
    'app._audit_row_payroll_cheque_visible(text,jsonb,jsonb)'::regprocedure,
    'app.instrument_live_lock_batch(uuid[])'::regprocedure,
    'app.instrument_print_history(uuid)'::regprocedure,
    'app.instrument_leaf_void(uuid,text,text,uuid)'::regprocedure,
    'app.instrument_book_get(uuid)'::regprocedure,
    'app._ledger_checks_payroll(date)'::regprocedure
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', sig);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', sig);
  END LOOP;
END $$;
