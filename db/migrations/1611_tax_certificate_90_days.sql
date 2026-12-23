-- 1611 Supplier tax certificate (attestation de regularite fiscale): 90 days instead of 6 months (REVIEW STOP: money).
--
-- Finance law 2027 (no 60-26, BO 7568 bis of 11 December 2026), article 7: CGI art. 117-IV now asks for a certificate
-- issued "since less than ninety (90) days" (before: less than six months). Art. 117-V (services) points to the same
-- certificate. Entry into force, point 18: the change applies to certificates ISSUED from 1 January 2027.
--
--   Issued before 2027-01-01: unchanged (0327), the six-month anniversary is the first expired day.
--   Issued from   2027-01-01: issued + 90 days is the first expired day (valid while the age is 0 to 89 days).
--
-- The date of ISSUE decides, not the date of the payment: a certificate of 31 December 2026 stays valid until 29 June 2027.
-- Same signature, owner, grants, volatility and search_path; callers (app._cgi_settlement, suppliers.get) do not change.
-- Settlements already recorded keep their stored evidence: nothing is recomputed.
CREATE OR REPLACE FUNCTION app.supplier_tax_certificate(p_issued_on date, p_today date)
  RETURNS TABLE (expires_on date, status text) LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT expiry, CASE WHEN p_issued_on IS NULL OR p_today IS NULL OR p_issued_on>p_today THEN 'missing'
                      WHEN p_today<expiry THEN 'valid' ELSE 'expired' END
  FROM (SELECT CASE WHEN p_issued_on < date '2027-01-01' THEN (p_issued_on + interval '6 months')::date
                    ELSE p_issued_on + 90 END AS expiry) d
$$;
