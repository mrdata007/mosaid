-- 0184: Marchés recommendations, slice R6 (plan §3.3 "0184"): public contracts made alone (MP3, 0130) count
-- as wins in the company's results. app._reco_results restated (same signature as 0181): the 0181 body
-- + the company's contracts with tender_id IS NULL, client_kind 'public', status not resilie, as gagne.
--
-- - A contract made from a tender is NOT added: its tender (stage gagne) already counts (no double count).
-- - A private contract is NOT added: it is not a public tender won (it would distort the win rates).
-- - our amount = initial_ttc_centimes (TTC, Q4); the same figure is the estimate, so the contract falls in
--   an amount band (nature × band in historique and patterns); the winner's amount: none.
-- - decided day = approval_notified_on (the day the approval was notified), else the Casablanca day of
--   created_at; procedure and place: unknown (the contract has neither); buyer type from the customer.
-- - Définitive / retenue cautions need nothing here: they sit in guarantees, which the headroom sums.
-- Dependants (read the columns by name, unchanged): app._reco_score (historique), app._reco_profile_complete,
-- app.marches_patterns, app.marches_price_position (lost rows only: a contract never enters the gap).

CREATE OR REPLACE FUNCTION app._reco_results()
  RETURNS TABLE (source text, id uuid, decided_on date, nature text, procedure text, buyer_type text, place text, object text,
                 estimate bigint, our_amount bigint, winning_amount bigint, amounts_basis text, result text, our_rank integer)
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid := app.current_company_id();
    v_ids uuid[];
  BEGIN
    SELECT array_agg(t.id) INTO v_ids FROM public.tenders t WHERE t.company_id = c AND t.stage IN ('gagne', 'perdu');
    RETURN QUERY
      SELECT 'tender'::text, t.id, app._casablanca_day(t.result_at), t.nature, t.procedure, cu.buyer_type, t.place, t.object,
             t.estimate_centimes, nullif(a.ttc_centimes, 0), t.winning_amount_centimes, 'ttc'::text, t.stage, t.our_rank
        FROM public.tenders t
        LEFT JOIN public.customers cu ON cu.company_id = t.company_id AND cu.id = t.buyer_customer_id
        LEFT JOIN app.tender_bid_amounts(coalesce(v_ids, '{}')) a ON a.tender_id = t.id
       WHERE t.company_id = c AND t.id = ANY (coalesce(v_ids, '{}'))
      UNION ALL
      SELECT 'history'::text, x.id, x.decided_on, x.nature, x.procedure, x.buyer_type, x.place, x.object,
             x.estimate_centimes, x.our_amount_centimes, x.winning_amount_centimes, x.amounts_basis, x.result, x.our_rank
        FROM public.tender_history_entries x
       WHERE x.company_id = c
      UNION ALL
      SELECT 'contract'::text, k.id, coalesce(k.approval_notified_on, app._casablanca_day(k.created_at)), k.nature, NULL::text, cu.buyer_type,
             NULL::text, k.object, k.initial_ttc_centimes, k.initial_ttc_centimes, NULL::bigint, 'ttc'::text, 'gagne'::text, NULL::integer
        FROM public.contracts k
        LEFT JOIN public.customers cu ON cu.company_id = k.company_id AND cu.id = k.customer_id
       WHERE k.company_id = c AND k.tender_id IS NULL AND k.client_kind = 'public' AND k.status <> 'resilie';
  END
  $$;

ALTER FUNCTION app._reco_results() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._reco_results() FROM PUBLIC;
