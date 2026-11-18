-- 0051: quote status moves only along the allowed paths, for every role (app_owner and superuser
-- included), not just through the functions (Sonnet follow-up on 0049).
--   draft -> sent (send_quote), draft -> cancelled (cancel_quote)
--   sent  -> accepted (accept_quote / confirm_quote), refused (refuse_quote), cancelled (cancel_quote),
--            expired (kept for the later expiry job)
-- Anything else (e.g. accepted -> cancelled, refused -> sent, back to draft) -> invalid_transition.
-- Fires only when the status really changes; other column rules stay with quotes_immutable (0049).

CREATE FUNCTION app.tg_quote_transition() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NOT ((OLD.status::text = 'draft' AND NEW.status::text IN ('sent', 'cancelled'))
            OR (OLD.status::text = 'sent' AND NEW.status::text IN ('accepted', 'refused', 'cancelled', 'expired'))) THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_quote_transition() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_quote_transition() FROM PUBLIC;

CREATE TRIGGER quotes_transition BEFORE UPDATE OF status ON public.quotes
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION app.tg_quote_transition();
