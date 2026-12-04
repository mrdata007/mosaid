-- A restore creates the private marker schema before loading the archive. Fresh and routinely
-- migrated databases have no marker. The runtime roles cannot create or remove a database schema.
CREATE OR REPLACE FUNCTION app._require_recovery_numbering_ready() RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF to_regnamespace('numbering_recovery_hold') IS NOT NULL THEN
    IF to_regprocedure('app._numbering_register_is_applying()') IS NOT NULL THEN
      IF app._numbering_register_is_applying() THEN RETURN; END IF;
    END IF;
    RAISE EXCEPTION 'recovery_numbering_hold';
  END IF;
  IF to_regprocedure('app._require_numbering_register_writer()') IS NOT NULL THEN
    PERFORM app._require_numbering_register_writer();
  END IF;
END;
$$;
ALTER FUNCTION app._require_recovery_numbering_ready() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._require_recovery_numbering_ready() FROM PUBLIC, app_user;

CREATE OR REPLACE FUNCTION app.recovery_numbering_notice() RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  RETURN app.is_owner() AND NOT app._payroll_ai_channel()
    AND to_regnamespace('numbering_recovery_hold') IS NOT NULL;
END;
$$;
ALTER FUNCTION app.recovery_numbering_notice() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.recovery_numbering_notice() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.recovery_numbering_notice() TO app_user;

CREATE OR REPLACE FUNCTION app._recovery_numbering_transition() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app._require_recovery_numbering_ready();
  IF TG_LEVEL = 'STATEMENT' THEN RETURN NULL; END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION app._recovery_numbering_transition() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._recovery_numbering_transition() FROM PUBLIC, app_user;

-- A legal numbering update is still uncommitted when this check runs. Taking the writer
-- lock once per statement both drains it on sealing and rolls the update back if seal wins.
CREATE OR REPLACE FUNCTION app._recovery_ledger_numbering_statement() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM recovery_ledger_rows WHERE number IS NOT NULL) THEN
    PERFORM app._require_recovery_numbering_ready();
  END IF;
  RETURN NULL;
END;
$$;
ALTER FUNCTION app._recovery_ledger_numbering_statement() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._recovery_ledger_numbering_statement() FROM PUBLIC, app_user;

-- Restore runs this same source before committing an older archive. Its schema may not
-- yet have all the surfaces; the normal migration installs them after later DDL runs.
DO $guards$
BEGIN
  IF to_regclass('public.document_counters') IS NOT NULL THEN
    -- All app.next_document_number callers and direct first-number setup/reset.
    CREATE OR REPLACE TRIGGER recovery_numbering_hold
    BEFORE INSERT OR UPDATE OR DELETE ON public.document_counters
    FOR EACH STATEMENT EXECUTE FUNCTION app._recovery_numbering_transition();
  END IF;

  IF to_regclass('public.ledger_entries') IS NOT NULL THEN
    -- Both period numbering and immediate numbering by posts/reversals in a closing state.
    CREATE OR REPLACE TRIGGER recovery_numbering_insert
    BEFORE INSERT ON public.ledger_entries
    FOR EACH ROW WHEN (NEW.number IS NOT NULL) EXECUTE FUNCTION app._recovery_numbering_transition();
    CREATE OR REPLACE TRIGGER recovery_numbering_update
    AFTER UPDATE ON public.ledger_entries REFERENCING NEW TABLE AS recovery_ledger_rows
    FOR EACH STATEMENT EXECUTE FUNCTION app._recovery_ledger_numbering_statement();
  END IF;

  IF to_regclass('public.service_orders') IS NOT NULL THEN
    CREATE OR REPLACE TRIGGER recovery_numbering_hold BEFORE INSERT ON public.service_orders
    FOR EACH ROW EXECUTE FUNCTION app._recovery_numbering_transition();
  END IF;

  IF to_regclass('public.contract_amendments') IS NOT NULL THEN
    CREATE OR REPLACE TRIGGER recovery_numbering_hold BEFORE INSERT ON public.contract_amendments
    FOR EACH ROW EXECUTE FUNCTION app._recovery_numbering_transition();
  END IF;

  IF to_regclass('public.attachements') IS NOT NULL THEN
    CREATE OR REPLACE TRIGGER recovery_numbering_hold BEFORE INSERT ON public.attachements
    FOR EACH ROW EXECUTE FUNCTION app._recovery_numbering_transition();
  END IF;

  IF to_regclass('public.decomptes') IS NOT NULL THEN
    CREATE OR REPLACE TRIGGER recovery_numbering_hold BEFORE INSERT ON public.decomptes
    FOR EACH ROW EXECUTE FUNCTION app._recovery_numbering_transition();
  END IF;

  IF to_regclass('public.instrument_leaves') IS NOT NULL THEN
    -- The terminal register also depends on released reservations and spoiled/lost leaves.
    -- Serialize every change in availability with the source cutoff.
    CREATE OR REPLACE TRIGGER recovery_numbering_insert
    BEFORE INSERT ON public.instrument_leaves
    FOR EACH ROW EXECUTE FUNCTION app._recovery_numbering_transition();
    CREATE OR REPLACE TRIGGER recovery_numbering_update
    BEFORE UPDATE OF state, issued_instrument_id ON public.instrument_leaves
    FOR EACH ROW WHEN (OLD.state IS DISTINCT FROM NEW.state OR OLD.issued_instrument_id IS DISTINCT FROM NEW.issued_instrument_id)
    EXECUTE FUNCTION app._recovery_numbering_transition();
  END IF;
END
$guards$;

-- Restated from 0992_instrument_printing.sql:277; only the hold on opening a live print is new.
DO $print_guard$
BEGIN
  IF to_regprocedure('app.instrument_print_open(uuid)') IS NOT NULL THEN
    EXECUTE $ddl$
CREATE OR REPLACE FUNCTION app.instrument_print_open(p_job uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
DECLARE c uuid:=app.current_company_id(); j public.print_jobs; n text;
BEGIN
  PERFORM app._cheque_require('cheques.issue');
  SELECT * INTO j FROM public.print_jobs WHERE company_id=c AND id=p_job AND requested_by=app.current_user_id() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  IF j.result NOT IN ('pending','test') OR j.sha256 IS NOT NULL THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  IF j.snapshot#>>'{paper,lang}'='ar' AND NOT app.cheque_words_ar_confirmed() THEN RAISE EXCEPTION 'arabic_words_unconfirmed'; END IF;
  IF j.result='pending' THEN
    PERFORM app._require_recovery_numbering_ready();
    SELECT f.number INTO n FROM public.instrument_leaves f JOIN public.issued_instruments i
      ON (i.company_id,i.id,i.leaf_id)=(f.company_id,f.issued_instrument_id,f.id)
      WHERE f.company_id=c AND f.id=j.leaf_id AND f.issued_instrument_id=j.issued_instrument_id AND f.book_id=j.book_id
        AND f.state='printing' AND i.state IN ('prepared','printed') FOR SHARE OF f,i;
    IF NOT FOUND THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  END IF;
  RETURN jsonb_build_object('snapshot',j.snapshot,'bookId',j.book_id,'number',n,'layoutId',j.layout_id,
    'profileId',j.printer_profile_id,'revision',j.profile_revision);
END $$;

    $ddl$;
    ALTER FUNCTION app.instrument_print_open(uuid) OWNER TO app_owner;
    REVOKE ALL ON FUNCTION app.instrument_print_open(uuid) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION app.instrument_print_open(uuid) TO app_user;
  END IF;
END
$print_guard$;
