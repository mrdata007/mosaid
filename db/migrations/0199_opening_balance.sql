-- 0199: opening open items as public ops (Excel imports plan 2026-11-19, T4; Ali Q3: "opening
-- invoices are an OPENING BALANCE"). REVIEW STOP: money.
--
-- What Ali asked: an opening unpaid invoice counts in what the customer owes (aging, unpaid /
-- overdue figures, document_open) and in the supplier balances, a payment can be allocated against
-- it; it is NOT revenue, NOT in the sales / purchase analysis, NOT in the VAT summary.
-- Checked against the latest body of every read (no change needed, nothing restated here):
--   receivables / payables aging   app._aging (0035)               kind IN ('invoice', 'opening')  -> counted
--   open amount per document       app._document_open_rows (0076)  kind IN ('invoice', 'opening')  -> counted
--   (accounting.dashboard unpaid / overdue, invoices.get / bills.get / bills.list payment state)
--   allocation                     app._allocate (0033)            refuses only credit notes        -> allowed
--   VAT summary (by document)      app.vat_summary (0036)          kind IN ('invoice', 'credit_note') -> left out
--   VAT settled (by payment)       app.vat_settled_summary (0036)  docs: kind = 'invoice' only      -> left out
--   sales analysis / revenue       invoices.aggregate (registry)   kind IN ('invoice', 'credit_note') -> left out
--   purchase analysis              purchase_orders.aggregate / kpis read orders; bill lines joins
--                                  (openings have no lines, no project)                            -> left out
--   customers / suppliers counters invoiceCount / billCount       kind = 'invoice'                 -> left out
-- No credit-limit and no customer-statement (relevé) read exists yet; when one is written it must
-- read app._document_open_rows / app._aging (openings included). api/test/opening-items.test.ts
-- proves each line above with real ops.
--
-- What this file adds: the 0042 functions are not replay-safe for a retried request (the second call
-- answers duplicate_document, so the client cannot tell "done" from "refused"). Two wrappers, the
-- 0047 pattern: the function's own permission first, app._event_begin (event lock; same event + same
-- content -> the first id; another kind or other content -> invalid_event), the 0042 function
-- unchanged, app._event_end.
--   app.add_customer_open_item_once  kind 'customer_open_item'  sales.post
--   app.add_supplier_open_item_once  kind 'supplier_open_item'  purchases.post
-- The same reference sent again with ANOTHER event id is still refused by 0042 (duplicate_document;
-- the unique index invoices_opening_ref_uq / supplier_invoices_opening_ref_uq is the second lock).
-- client_events kinds are documented in db/README.md (no CHECK list since 0064 / 0074).
--
-- Error codes: those of app._event_begin and of the 0042 functions. No new code.

CREATE FUNCTION app.add_customer_open_item_once(p_event uuid, p_customer_id uuid, p_reference text, p_amount_centimes bigint,
                                                p_date date, p_due_date date)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('sales.post');
    h := md5(jsonb_build_array(p_customer_id, p_reference, p_amount_centimes, p_date, p_due_date)::text);
    v := app._event_begin(p_event, 'customer_open_item', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.add_customer_open_item(p_customer_id, p_reference, p_amount_centimes, p_date, p_due_date);
    RETURN app._event_end(p_event, 'customer_open_item', h, v);
  END
  $$;

CREATE FUNCTION app.add_supplier_open_item_once(p_event uuid, p_supplier_id uuid, p_reference text, p_supplier_ref text,
                                                p_amount_centimes bigint, p_date date, p_due_date date)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('purchases.post');
    h := md5(jsonb_build_array(p_supplier_id, p_reference, p_supplier_ref, p_amount_centimes, p_date, p_due_date)::text);
    v := app._event_begin(p_event, 'supplier_open_item', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.add_supplier_open_item(p_supplier_id, p_reference, p_supplier_ref, p_amount_centimes, p_date, p_due_date);
    RETURN app._event_end(p_event, 'supplier_open_item', h, v);
  END
  $$;

ALTER FUNCTION app.add_customer_open_item_once(uuid, uuid, text, bigint, date, date) OWNER TO app_owner;
ALTER FUNCTION app.add_supplier_open_item_once(uuid, uuid, text, text, bigint, date, date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.add_customer_open_item_once(uuid, uuid, text, bigint, date, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.add_supplier_open_item_once(uuid, uuid, text, text, bigint, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.add_customer_open_item_once(uuid, uuid, text, bigint, date, date) TO app_user;
GRANT EXECUTE ON FUNCTION app.add_supplier_open_item_once(uuid, uuid, text, text, bigint, date, date) TO app_user;
