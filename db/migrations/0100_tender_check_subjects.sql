-- 0100: the Checker subjects of Marchés publics MP1 (0068): tender_bid, guarantee, company_qualification.
-- Its own file because 0075 (merged) drops and re-adds the subject_type CHECK of text_checks with its
-- own list, and 0075 runs AFTER 0068 on an empty database: the widening must come after 0075 (rule of
-- plan-new-apps §7 "lower number merged after a higher one"). Number 0100 (Fable verdict MP1: 0099 is
-- Achats A3d). The list is the FULL one: 'worker_identity' comes from C2a (0080, merged first); a
-- missing subject would make this file fail on a database already holding such a check.
-- Later subjects (0070 contract_terms, 0071 decompte_approved) follow the same pattern: drop the one
-- subject_type CHECK, add the full list back.

DO $$
DECLARE
  r record;
  v_dropped integer := 0;
BEGIN
  FOR r IN SELECT c.conname FROM pg_constraint c
            WHERE c.conrelid = 'public.text_checks'::regclass AND c.contype = 'c'
              AND pg_get_constraintdef(c.oid) LIKE '%subject_type%' LOOP
    EXECUTE format('ALTER TABLE public.text_checks DROP CONSTRAINT %I', r.conname);
    v_dropped := v_dropped + 1;
  END LOOP;
  IF v_dropped <> 1 THEN
    RAISE EXCEPTION '0100: expected one subject_type CHECK on text_checks, found %', v_dropped;
  END IF;
END
$$;
ALTER TABLE public.text_checks ADD CONSTRAINT text_checks_subject_type_check
  CHECK (subject_type IN ('company_legal', 'customer', 'supplier', 'invoice', 'supplier_invoice', 'worker_identity',
                          'tender_bid', 'guarantee', 'company_qualification'));
