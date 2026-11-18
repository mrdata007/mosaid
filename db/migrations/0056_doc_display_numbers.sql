-- 0056: printed numbers of quotes, sales orders and delivery notes (Plan 4b W10c-3). The numbering
-- itself is unchanged (an integer per series and year, gap-free, given at sending / posting); the
-- printed form is built on read by ONE fixed function, as invoices do (0035): quote DV-YYYY-NNNN,
-- sales order BC-YYYY-NNNN, delivery note BL-YYYY-NNNN (at least 4 digits, more when needed; the year
-- is required because numbers restart each year). A draft (no number) -> NULL. Invoices keep their
-- stored display_number (FA- / AV-), untouched.
--   app._doc_display_number(kind, year, number)         the printed number (IMMUTABLE)
--   app._doc_number_matches(kind, year, number, text)   number search: 'DV-2026-0211' (any case, the
--       prefix of THIS kind only), '2026-211' / '2026-0211', '211' / '0211'. Anything else -> false.
-- Both pure (no table read), so app_user may call them; they leak nothing.

CREATE FUNCTION app._doc_prefix(p_kind text) RETURNS text
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    RETURN CASE p_kind WHEN 'quote' THEN 'DV' WHEN 'sales_order' THEN 'BC' WHEN 'delivery_note' THEN 'BL' END;
  END
  $$;

CREATE FUNCTION app._doc_display_number(p_kind text, p_year integer, p_number integer) RETURNS text
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_prefix text := app._doc_prefix(p_kind);
  BEGIN
    IF v_prefix IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_year IS NULL OR p_number IS NULL THEN
      RETURN NULL;
    END IF;
    RETURN v_prefix || '-' || p_year::text || '-' || lpad(p_number::text, greatest(4, length(p_number::text)), '0');
  END
  $$;

CREATE FUNCTION app._doc_number_matches(p_kind text, p_year integer, p_number integer, p_text text) RETURNS boolean
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    t text := upper(btrim(coalesce(p_text, '')));
    m text[];
  BEGIN
    IF p_number IS NULL OR p_year IS NULL THEN
      RETURN false;
    END IF;
    IF t ~ '^[0-9]{1,9}$' THEN
      RETURN t::integer = p_number;
    END IF;
    m := regexp_match(t, '^(?:([A-Z]{2})-)?([0-9]{4})-([0-9]{1,9})$');
    IF m IS NULL OR (m[1] IS NOT NULL AND m[1] IS DISTINCT FROM app._doc_prefix(p_kind)) THEN
      RETURN false;
    END IF;
    RETURN m[2]::integer = p_year AND m[3]::integer = p_number;
  END
  $$;

ALTER FUNCTION app._doc_prefix(text) OWNER TO app_owner;
ALTER FUNCTION app._doc_display_number(text, integer, integer) OWNER TO app_owner;
ALTER FUNCTION app._doc_number_matches(text, integer, integer, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._doc_prefix(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._doc_display_number(text, integer, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._doc_number_matches(text, integer, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._doc_prefix(text) TO app_user;
GRANT EXECUTE ON FUNCTION app._doc_display_number(text, integer, integer) TO app_user;
GRANT EXECUTE ON FUNCTION app._doc_number_matches(text, integer, integer, text) TO app_user;
