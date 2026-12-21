-- 1593: two PIN-gated money bodies no longer callable by app_user (security review 2026-12-21, same class as 1580 part 3).
--
-- 1320 (PIN reduction) put the PIN gate of two money ops in their _once wrappers, not in the bodies:
--   credit_notes.post         -> app.post_credit_note_once   -> app.pin_gate_amount('credit_note', TTC)        (5 000 DH)
--   supplier_payments.record  -> app.record_supplier_payment_noted -> app.record_supplier_payment_once
--                                -> app.pin_gate_amount('supplier_payment', amount)                            (10 000 DH)
-- but app.post_credit_note(uuid) and app.record_supplier_payment(...) kept their EXECUTE grant to app_user (0029 / 0776 /
-- 0901 and 1165). Any SQL run as app_user could call them directly and so skip: the PIN above the threshold, the day's
-- PIN-free total (the "20 payments of 9 999" rule), the AI-channel / connector refusal of every gate, and the
-- client-event replay check. 1580 closed exactly this for four other bodies (open items, delivery-note and receipt
-- cancels); these two were missed.
--
-- Fix: EXECUTE is revoked from app_user on the two bodies. Every caller left in the database is a SECURITY DEFINER
-- function owned by app_owner, so it keeps working unchanged:
--   app.post_credit_note        <- app.post_credit_note_once (1320) only;
--   app.record_supplier_payment <- app.record_supplier_payment_once (1320), and the cheque / LCN handover
--                                  app._cheque_supplier_payment (invoker) reached only from app.instrument_give /
--                                  app.instrument_live_begin (definer, app_owner; their own app._cheque_pin, every time).
-- The API calls only the wrappers (api/src/registry/money.ts); the seed CLI uses app.record_supplier_payment_noted.
-- No op, no PIN threshold, no screen changes: the web already asks the PIN on a 401 pin_required for both ops.
--
-- No row is written, rewritten or deleted; no function body is restated. Safe to run twice (REVOKE is idempotent).
-- Rollback: a new migration with GRANT EXECUTE on the two functions to app_user.

REVOKE EXECUTE ON FUNCTION app.post_credit_note(uuid) FROM PUBLIC, app_user;
REVOKE EXECUTE ON FUNCTION app.record_supplier_payment(uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, text, uuid, uuid)
  FROM PUBLIC, app_user;

-- The wrappers stay definer functions of app_owner with a fixed search_path (fail the migration otherwise, so a later
-- restatement that dropped SECURITY DEFINER could never silently break both ops).
DO $$
DECLARE
  f text;
  p record;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.post_credit_note(uuid)',
    'app.post_credit_note_once(uuid,uuid)',
    'app.record_supplier_payment(uuid,app.payment_method,bigint,date,jsonb,uuid,jsonb,text,uuid,uuid)',
    'app.record_supplier_payment_once(uuid,uuid,app.payment_method,bigint,date,jsonb,uuid,jsonb,uuid)'
  ] LOOP
    SELECT x.prosecdef, pg_get_userbyid(x.proowner) AS owner, x.proconfig INTO p FROM pg_proc x WHERE x.oid = f::regprocedure;
    IF NOT p.prosecdef OR p.owner <> 'app_owner' OR NOT EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%') THEN
      RAISE EXCEPTION '1593: % must be SECURITY DEFINER, owned by app_owner, with a fixed search_path', f;
    END IF;
  END LOOP;
END $$;
