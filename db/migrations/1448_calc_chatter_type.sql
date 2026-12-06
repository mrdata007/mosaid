-- 1448: Calculateur, screen polish (shots review 2026-12-05, item 9): a calculation can carry activities (« À chiffrer »).
-- Value only: PostgreSQL refuses to USE an enum value in the transaction that adds it, and each migration is one transaction
-- (same reason as 0063), so the value is used from 1449 on.
--   calc_estimate   one calculation of the Calculateur de devis (public.calc_estimates)
ALTER TYPE app.chatter_record_type ADD VALUE IF NOT EXISTS 'calc_estimate';
