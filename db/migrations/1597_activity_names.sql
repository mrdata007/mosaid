-- 1597: every planned activity says the name of its record (midscene test, 2026-12-22).
--
-- The clock menu of the top bar listed "Opportunité" four times and "Devis" five times, and the confirmed quote DV-2026-0086 as
-- "86". app.my_activities (clock menu, activity view, "Mon profil", CSV / Excel of one's activities) answered the bare number of a
-- quote, an order or a delivery note, nothing for their drafts, and nothing at all for the other record types an activity can sit on.
--
-- Now record_label is what the record's own screen calls it:
--   quote, sales order, delivery note, purchase order, receipt  the printed number (app._doc_display_number, 0056: DV-2026-0086);
--                                                               a draft has none: its customer / supplier
--   invoice                                                     the printed number; an opening invoice its typed reference; a draft its customer
--   supplier bill                                               year/number, an opening bill its typed reference; not confirmed yet: its
--                                                               supplier, else the supplier's own reference
--   payment, production run                                     year/number
--   expense                                                     its supplier, else its category, else year/number
--   opportunity, task, tender, contract                         its name, title, reference, number
--   guarantee                                                   its tender's reference, else its contract's number, else the bank's reference
--   customer, supplier, product, item, employee, project, calculation   unchanged
--
-- Restated from its latest definition, 1449_calc_ask_price.sql section 4 (0045 -> 0046 -> 1449). Only the label changed: same
-- signature, same rows, same caller check, same owner and rights (restated below).
--
-- Who reads a name: unchanged. The label stays NULL unless app._chatter_visible(type, id) is true: the caller's own right to open that
-- record. This function is a definer one (row rules do not apply inside), so what that check does not cover is asked here, exactly
-- as the row rules ask it:
--   * the customer's or supplier's name of a document: partners.view (customers_select / suppliers_select, 0024);
--   * a receipt into a site store hidden from the caller: no label (receipts_select, 0170);
--   * the contract behind a guarantee: contracts.view (contracts_select, 0130).

CREATE OR REPLACE FUNCTION app.my_activities()
  RETURNS TABLE (id uuid, record_type text, record_id uuid, record_label text, activity_type_id uuid, type_key text, type_name text,
                 type_icon text, summary text, due_date date, due_state text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_partners boolean;
    v_contracts boolean;
  BEGIN
    IF c IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    v_partners := app.has_permission('partners.view');
    v_contracts := app.has_permission('contracts.view');
    RETURN QUERY
      SELECT a.id, a.record_type::text, a.record_id,
             CASE WHEN app._chatter_visible(a.record_type, a.record_id) THEN CASE a.record_type
               WHEN 'quote' THEN (SELECT coalesce(app._doc_display_number('quote', x.year, x.number), CASE WHEN v_partners THEN k.name END)
                                    FROM public.quotes x JOIN public.customers k ON k.company_id = x.company_id AND k.id = x.customer_id
                                   WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'sales_order' THEN (SELECT app._doc_display_number('sales_order', x.year, x.number)
                                          FROM public.sales_orders x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'delivery_note' THEN (SELECT coalesce(app._doc_display_number('delivery_note', x.year, x.number), CASE WHEN v_partners THEN k.name END)
                                            FROM public.delivery_notes x JOIN public.customers k ON k.company_id = x.company_id AND k.id = x.customer_id
                                           WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'invoice' THEN (SELECT coalesce(x.display_number, x.opening_ref, CASE WHEN v_partners THEN k.name END)
                                      FROM public.invoices x JOIN public.customers k ON k.company_id = x.company_id AND k.id = x.customer_id
                                     WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'purchase_order' THEN (SELECT coalesce(app._doc_display_number('purchase_order', x.year, x.number), CASE WHEN v_partners THEN s.name END)
                                             FROM public.purchase_orders x JOIN public.suppliers s ON s.company_id = x.company_id AND s.id = x.supplier_id
                                            WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'receipt' THEN (SELECT coalesce(app._doc_display_number('receipt', x.year, x.number), CASE WHEN v_partners THEN s.name END)
                                      FROM public.receipts x LEFT JOIN public.suppliers s ON s.company_id = x.company_id AND s.id = x.supplier_id
                                     WHERE x.company_id = c AND x.id = a.record_id AND app.can_see_stock_location(x.location_id))
               WHEN 'supplier_invoice' THEN (SELECT coalesce(x.opening_ref, x.year::text || '/' || lpad(x.number::text, greatest(4, length(x.number::text)), '0'),
                                                             CASE WHEN v_partners THEN s.name END, x.supplier_ref)
                                               FROM public.supplier_invoices x LEFT JOIN public.suppliers s ON s.company_id = x.company_id AND s.id = x.supplier_id
                                              WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'payment' THEN (SELECT x.year::text || '/' || lpad(x.number::text, greatest(4, length(x.number::text)), '0')
                                      FROM public.payments x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'expense' THEN (SELECT coalesce(CASE WHEN v_partners THEN s.name END, g.name,
                                                    x.year::text || '/' || lpad(x.number::text, greatest(4, length(x.number::text)), '0'))
                                      FROM public.expenses x LEFT JOIN public.suppliers s ON s.company_id = x.company_id AND s.id = x.supplier_id
                                      LEFT JOIN public.expense_categories g ON g.company_id = x.company_id AND g.id = x.category_id
                                     WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'production_run' THEN (SELECT x.year::text || '/' || lpad(x.number::text, greatest(4, length(x.number::text)), '0')
                                             FROM public.production_runs x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'customer' THEN (SELECT x.name FROM public.customers x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'supplier' THEN (SELECT x.name FROM public.suppliers x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'product' THEN (SELECT x.name FROM public.products x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'item' THEN (SELECT x.name FROM public.items x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'employee' THEN (SELECT x.display_name FROM public.employees x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'project' THEN (SELECT x.name FROM public.projects x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'project_task' THEN (SELECT x.title FROM public.project_tasks x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'opportunity' THEN (SELECT x.name FROM public.opportunities x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'tender' THEN (SELECT x.reference FROM public.tenders x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'guarantee' THEN (SELECT coalesce(t2.reference, CASE WHEN v_contracts THEN k.number END, x.reference)
                                        FROM public.guarantees x LEFT JOIN public.tenders t2 ON t2.company_id = x.company_id AND t2.id = x.tender_id
                                        LEFT JOIN public.contracts k ON k.company_id = x.company_id AND k.id = x.contract_id
                                       WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'public_contract' THEN (SELECT x.number FROM public.contracts x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'calc_estimate' THEN (SELECT x.title FROM public.calc_estimates x WHERE x.company_id = c AND x.id = a.record_id)
             END END,
             a.activity_type_id, t.key, t.name, t.icon, a.summary, a.due_date, app._due_state(a.due_date)
        FROM public.record_activities a
        JOIN public.activity_types t ON t.company_id = a.company_id AND t.id = a.activity_type_id
       WHERE a.company_id = c AND a.assigned_user_id = app.current_user_id() AND a.state = 'planned';
  END
  $$;
ALTER FUNCTION app.my_activities() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.my_activities() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_activities() TO app_user;
