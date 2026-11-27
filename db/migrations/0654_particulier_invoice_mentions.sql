-- 0654: an invoice to a private person (Particulier) needs no company identifiers of the buyer.
--
-- Trade swarm 2026-11-26 (EPI-002): a grocery could not confirm a 52 DH invoice to a walk-in customer of type
-- Particulier (is_company = false) without inventing a raison sociale (and, believing the message, an ICE and
-- an IF). Moroccan B2C invoices name the buyer; the buyer's ICE is for business customers only (already so:
-- rule buyer.ice has scope 'buyer_company'), the buyer's IF is not a required mention at all.
--
-- app._missing_mentions restated from 0029: for a buyer that is not a company, 'buyer.legal_name' is met by the
-- customer's name (the person's name, what the invoice PDF prints when no raison sociale is set:
-- api/src/pdf/routes.ts). Everything else unchanged: business customers (is_company true or unknown) still
-- need their raison sociale and ICE; the address is still required for everyone; seller rules untouched.
-- Every posting path (invoices, décompte invoices, credit notes) and app.invoice_missing_mentions read this one
-- function, so none of them is restated. The screen names the missing field and whose it is through
-- app.invoice_missing_mentions (op invoices.missing_mentions).

CREATE OR REPLACE FUNCTION app._missing_mentions(p_kind app.receivable_kind, p_seller jsonb, p_buyer jsonb, p_doc jsonb) RETURNS text[]
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(array_agg(r.key ORDER BY r.key), '{}')
      FROM public.invoice_mention_rules r
     WHERE r.required
       AND CASE r.scope
             WHEN 'seller' THEN nullif(btrim(p_seller ->> split_part(r.key, '.', 2)), '') IS NULL
             WHEN 'buyer' THEN nullif(btrim(p_buyer ->> split_part(r.key, '.', 2)), '') IS NULL
                               AND NOT (r.key = 'buyer.legal_name'
                                        AND NOT coalesce((p_buyer ->> 'is_company')::boolean, true)
                                        AND nullif(btrim(p_buyer ->> 'name'), '') IS NOT NULL)
             WHEN 'buyer_company' THEN coalesce((p_buyer ->> 'is_company')::boolean, true)
                                       AND nullif(btrim(p_buyer ->> split_part(r.key, '.', 2)), '') IS NULL
             WHEN 'invoice' THEN p_kind = 'invoice' AND nullif(btrim(p_doc ->> split_part(r.key, '.', 2)), '') IS NULL
             ELSE true
           END
  $$;
