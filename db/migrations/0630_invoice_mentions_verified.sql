-- Invoice mention rules confirmed (Ali, 2026-11-26), from the seller legal-profile matrix
-- (docs: STATUS.md 2026-11-26; full per-legal-form rules come in a later lane).
-- 1. CNSS is optional on invoices for every legal form: printed when filled, never blocks invoicing.
-- 2. Share capital is required only for SARL / SARL AU / SA / SAS, which this flat table can't express yet:
--    it becomes optional until the legal-form profiles exist (it stays printed when filled).
-- 3. Every remaining required rule is verified, so official invoicing can be switched on once a company's
--    own legal details are complete and approved. Switching on still re-checks those details (0563).
UPDATE public.invoice_mention_rules
   SET required = false,
       note = 'optional: printed when filled (Ali 2026-11-26, CNSS not mandatory on invoices)'
 WHERE key = 'seller.cnss_number';

UPDATE public.invoice_mention_rules
   SET required = false,
       note = 'optional until legal-form profiles: required for SARL/SA/SAS (Ali 2026-11-26)'
 WHERE key = 'seller.capital_text';

UPDATE public.invoice_mention_rules
   SET verified = true,
       note = coalesce(nullif(regexp_replace(note, '\s*\[Verify[^]]*\]', '', 'g'), ''), 'confirmed')
              || ' (confirmed Ali 2026-11-26)'
 WHERE required AND NOT verified;
