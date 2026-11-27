-- 0661 (W2-B, BTP-012): a contract whose prices are NOT revisable has complete terms without a
-- "TVA de la révision".
--
-- 0130 counted revision_vat_rate_bp among the required terms. It is defaulted to the lines' rate
-- when every price line has the same rate, so a contract with two rates (or a set filled by hand)
-- stayed terms_incomplete on "Demander la vérification" / decomptes.create / decomptes.propose until
-- someone typed a rate that is never used. With revisable = false no revision is computed from it:
--   * a décompte with a non-zero revision_prix and no rate is still refused (0132 / 0239
--     _decompte_cum: terms_incomplete), whatever this function says;
--   * an avenant without its own rate is still refused (0131: terms_incomplete).
-- revisable = true (or NULL: not decided) keeps the rate required, as before.
-- Same signature, owner and grants as 0130 (CREATE OR REPLACE keeps them).
CREATE OR REPLACE FUNCTION app._contract_terms_complete(k public.contracts) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT k.caution_definitive_bp IS NOT NULL AND k.caution_definitive_days IS NOT NULL AND k.retenue_bp IS NOT NULL
       AND k.retenue_cap_bp IS NOT NULL AND k.retenue_basis IS NOT NULL AND k.retenue_replaced_by_caution IS NOT NULL
       AND k.penalty_per_day_millionths IS NOT NULL AND k.penalty_cap_bp IS NOT NULL AND k.payment_days IS NOT NULL
       AND k.guarantee_months IS NOT NULL AND k.revisable IS NOT NULL
       AND (k.revision_vat_rate_bp IS NOT NULL OR k.revisable IS FALSE)
       AND k.payment_decree IS NOT NULL
       AND k.penalty_cap_bp::bigint * 100 >= k.penalty_per_day_millionths
  $$;
