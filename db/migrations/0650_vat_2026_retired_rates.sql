-- 0650: VAT 2026 — only 20 %, 10 % and 0 % on new sales documents.
--
-- Finance law 2024 (DGI note circulaire 737): from 2026-01-01 the Moroccan VAT rates are 20 %
-- (normal) and 10 % (reduced), plus exempt / 0 % operations. 7 % (700 bp) and 14 % (1400 bp) are
-- gone for operations invoiced from 2026. Documents dated 2024-2025 keep them (history).
--
-- Rule, raised as 'vat_rate_retired':
--   a sales line at 700 or 1400 bp on a document whose date is on or after 2026-01-01 is refused.
--   The date is the document's own date (quote_date / order_date / invoice_date); a draft without
--   a date yet takes today (Africa/Casablanca, app.today()), which is the date it will get.
-- Where:
--   * line writes   BEFORE INSERT / UPDATE OF vat_rate_bp on quote_lines, sales_order_lines,
--                   invoice_lines (every function that writes sales lines goes through them:
--                   quotes by hand / rep / estimate / opportunity, quote price edits, sales orders
--                   and accepted quotes, invoices, delivery-note and decompte invoices, credit notes).
--   * post / send   BEFORE UPDATE OF status on quotes (draft -> sent / accepted) and invoices
--                   (draft -> posted): a draft written earlier (or dated 2025 and re-dated) is
--                   refused at that moment. Existing drafts are NOT rewritten here.
-- Exceptions:
--   * kind 'opening' (imported history) is never checked.
--   * a credit note follows its original invoice: it may carry 7 % / 14 % when the corrected
--     invoice is dated before 2026-01-01, or when that posted invoice itself carries the rate
--     (an invoice posted before this migration must stay correctable).
-- Triggers instead of restating the write / post functions: one rule for every path, and no
-- overlap with the other lanes that restate post_invoice / create_credit_note. No function body,
-- no vat_rates row and no ledger / VAT-return computation changes; documents dated before 2026 are
-- untouched.

-- The date from which 700 / 1400 bp are refused, and whether a rate is retired on a date.
CREATE FUNCTION app.vat_rate_retired(p_rate_bp integer, p_date date) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT p_rate_bp IN (700, 1400) AND coalesce(p_date, DATE '2026-01-01') >= DATE '2026-01-01'
  $$;
GRANT EXECUTE ON FUNCTION app.vat_rate_retired(integer, date) TO app_user;

-- Is a retired rate still allowed on this invoice row (opening, or credit note of older history)?
CREATE FUNCTION app._vat_rate_history_allowed(p_company uuid, p_kind app.receivable_kind,
                                              p_corrects uuid, p_rate_bp integer) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT p_kind = 'opening'
        OR (p_kind = 'credit_note' AND EXISTS (
              SELECT 1 FROM public.invoices o
               WHERE o.company_id = p_company AND o.id = p_corrects
                 AND (o.invoice_date < DATE '2026-01-01'
                      OR (o.status = 'posted' AND EXISTS (
                            SELECT 1 FROM public.invoice_lines ol
                             WHERE ol.company_id = p_company AND ol.invoice_id = o.id AND ol.vat_rate_bp = p_rate_bp)))))
  $$;
ALTER FUNCTION app._vat_rate_history_allowed(uuid, app.receivable_kind, uuid, integer) OWNER TO app_owner;

-- quote_lines: the quote's date (a draft: today).
CREATE FUNCTION app.tg_quote_line_vat_2026() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_date date;
  BEGIN
    IF NEW.vat_rate_bp NOT IN (700, 1400) THEN
      RETURN NEW;
    END IF;
    SELECT q.quote_date INTO v_date FROM public.quotes q WHERE q.company_id = NEW.company_id AND q.id = NEW.quote_id;
    IF app.vat_rate_retired(NEW.vat_rate_bp, coalesce(v_date, app.today())) THEN
      RAISE EXCEPTION 'vat_rate_retired';
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_quote_line_vat_2026() OWNER TO app_owner;

-- sales_order_lines: the order's date.
CREATE FUNCTION app.tg_sales_order_line_vat_2026() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_date date;
  BEGIN
    IF NEW.vat_rate_bp NOT IN (700, 1400) THEN
      RETURN NEW;
    END IF;
    SELECT o.order_date INTO v_date FROM public.sales_orders o
     WHERE o.company_id = NEW.company_id AND o.id = NEW.sales_order_id;
    IF app.vat_rate_retired(NEW.vat_rate_bp, coalesce(v_date, app.today())) THEN
      RAISE EXCEPTION 'vat_rate_retired';
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_sales_order_line_vat_2026() OWNER TO app_owner;

-- invoice_lines: the invoice's date (a draft without one: today), with the history exceptions.
CREATE FUNCTION app.tg_invoice_line_vat_2026() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    i record;
  BEGIN
    IF NEW.vat_rate_bp NOT IN (700, 1400) THEN
      RETURN NEW;
    END IF;
    SELECT x.kind, x.invoice_date, x.corrects_invoice_id INTO i
      FROM public.invoices x WHERE x.company_id = NEW.company_id AND x.id = NEW.invoice_id;
    IF NOT FOUND THEN
      RETURN NEW;
    END IF;
    IF app.vat_rate_retired(NEW.vat_rate_bp, coalesce(i.invoice_date, app.today()))
       AND NOT app._vat_rate_history_allowed(NEW.company_id, i.kind, i.corrects_invoice_id, NEW.vat_rate_bp) THEN
      RAISE EXCEPTION 'vat_rate_retired';
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_invoice_line_vat_2026() OWNER TO app_owner;

-- quotes: draft -> sent / accepted, every line against the date the quote gets.
CREATE FUNCTION app.tg_quote_send_vat_2026() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF OLD.status = 'draft' AND NEW.status IN ('sent', 'accepted') AND EXISTS (
         SELECT 1 FROM public.quote_lines l
          WHERE l.company_id = NEW.company_id AND l.quote_id = NEW.id
            AND app.vat_rate_retired(l.vat_rate_bp, coalesce(NEW.quote_date, app.today()))) THEN
      RAISE EXCEPTION 'vat_rate_retired';
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_quote_send_vat_2026() OWNER TO app_owner;

-- invoices: draft -> posted, every line against the posted date, with the history exceptions.
CREATE FUNCTION app.tg_invoice_post_vat_2026() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF OLD.status = 'draft' AND NEW.status = 'posted' AND NEW.kind <> 'opening' AND EXISTS (
         SELECT 1 FROM public.invoice_lines l
          WHERE l.company_id = NEW.company_id AND l.invoice_id = NEW.id
            AND app.vat_rate_retired(l.vat_rate_bp, coalesce(NEW.invoice_date, app.today()))
            AND NOT app._vat_rate_history_allowed(NEW.company_id, NEW.kind, NEW.corrects_invoice_id, l.vat_rate_bp)) THEN
      RAISE EXCEPTION 'vat_rate_retired';
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_invoice_post_vat_2026() OWNER TO app_owner;

CREATE TRIGGER vat_2026 BEFORE INSERT OR UPDATE OF vat_rate_bp ON public.quote_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_quote_line_vat_2026();
CREATE TRIGGER vat_2026 BEFORE INSERT OR UPDATE OF vat_rate_bp ON public.sales_order_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_sales_order_line_vat_2026();
CREATE TRIGGER vat_2026 BEFORE INSERT OR UPDATE OF vat_rate_bp ON public.invoice_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_invoice_line_vat_2026();
CREATE TRIGGER vat_2026 BEFORE UPDATE OF status ON public.quotes
  FOR EACH ROW EXECUTE FUNCTION app.tg_quote_send_vat_2026();
CREATE TRIGGER vat_2026 BEFORE UPDATE OF status ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION app.tg_invoice_post_vat_2026();

-- Definer functions: nobody calls them directly (triggers only).
REVOKE ALL ON FUNCTION app._vat_rate_history_allowed(uuid, app.receivable_kind, uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.tg_quote_line_vat_2026() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.tg_sales_order_line_vat_2026() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.tg_invoice_line_vat_2026() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.tg_quote_send_vat_2026() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.tg_invoice_post_vat_2026() FROM PUBLIC;
