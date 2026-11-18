-- 0049: Confirmer and Annuler on a quote (Plan 4b W-D4b §5, task W10b-7). No money moves.
--
-- 1. app.quote_status gains 'cancelled'. PostgreSQL refuses to USE a new enum value in the
--    transaction that adds it ("unsafe use of new value"), and this file is one transaction: the
--    check below compares status::text, and the function bodies are plpgsql (planned when called,
--    in a later transaction), so nothing here uses the value as an enum.
-- 2. The quotes check (status = 'draft') = (number IS NULL) becomes: a draft has no number, a
--    cancelled quote may or may not have one (a draft cancelled before it was ever sent has none),
--    every other status has one. Found by its definition, exactly one, else the migration stops.
-- 3. app.confirm_quote(quote) -> order id (sales.manage): draft OR sent -> accepted + sales order in
--    ONE transaction. A draft goes through app.send_quote first (numbered and dated today exactly
--    as "Envoyer" does; the series stays gap-free), then app.accept_quote; any error in either step
--    rolls the whole call back, so a failed Confirmer leaves the draft untouched and no number used.
--    Errors are those of the two functions (not_found, empty_document, invalid_rate, project_closed,
--    forbidden_role for a draft project without projects.manage, already_decided for accepted /
--    refused / expired / cancelled). A second call on the same quote -> already_decided, no second
--    order. app.accept_quote stays for phones (sent only).
-- 4. app.cancel_quote(quote) (sales.manage): draft or sent -> cancelled. Accepted / refused /
--    expired / cancelled -> already_decided; another company's quote -> not_found. Lines stay as they
--    are (they are only editable on a draft, 0028 trigger), the number of a sent quote is kept.

ALTER TYPE app.quote_status ADD VALUE 'cancelled';

DO $$
DECLARE
  v_names text[];
BEGIN
  SELECT array_agg(c.conname) INTO v_names
    FROM pg_constraint c
   WHERE c.conrelid = 'public.quotes'::regclass AND c.contype = 'c'
     AND pg_get_constraintdef(c.oid) LIKE '%status = ''draft''%number IS NULL%';
  IF coalesce(array_length(v_names, 1), 0) <> 1 THEN
    RAISE EXCEPTION 'quote_status_check_not_found: %', v_names;
  END IF;
  EXECUTE format('ALTER TABLE public.quotes DROP CONSTRAINT %I', v_names[1]);
END
$$;

ALTER TABLE public.quotes ADD CONSTRAINT quotes_status_number_check CHECK (
  CASE WHEN status::text = 'cancelled' THEN true
       ELSE (status::text = 'draft') = (number IS NULL)
  END);

CREATE FUNCTION app.confirm_quote(p_quote_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_status app.quote_status;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    SELECT x.status INTO v_status FROM public.quotes x
     WHERE x.company_id = app.current_company_id() AND x.id = p_quote_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status = 'draft' THEN
      PERFORM app.send_quote(p_quote_id);
    END IF;
    RETURN app.accept_quote(p_quote_id);
  END
  $$;

CREATE FUNCTION app.cancel_quote(p_quote_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_status app.quote_status;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    SELECT x.status INTO v_status FROM public.quotes x
     WHERE x.company_id = app.current_company_id() AND x.id = p_quote_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status::text NOT IN ('draft', 'sent') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    UPDATE public.quotes SET status = 'cancelled' WHERE id = p_quote_id;
  END
  $$;

ALTER FUNCTION app.confirm_quote(uuid) OWNER TO app_owner;
ALTER FUNCTION app.cancel_quote(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.confirm_quote(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.cancel_quote(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.confirm_quote(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.cancel_quote(uuid) TO app_user;
