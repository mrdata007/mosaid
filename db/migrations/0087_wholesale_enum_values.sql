-- 0087: enum values of the wholesale / distribution layer (plan 2026-11-18-plan-wholesale.md §4, slice G1).
-- Values only: PostgreSQL refuses to USE an enum value in the transaction that adds it, and each
-- migration is one transaction (same reason as 0018 / 0063 / 0078), so the values are used later.
--   chatter record types (app.chatter_record_type):
--     price_list       a price list (0089)
--     delivery_return  a bon de retour (0093)
--     delivery_round   a delivery round (0094)
--     bank_deposit     a bank deposit slip (0092)
--   Until each type is wired into app.chatter_require, it answers not_found (0064 ELSE branch).

ALTER TYPE app.chatter_record_type ADD VALUE 'price_list';
ALTER TYPE app.chatter_record_type ADD VALUE 'delivery_return';
ALTER TYPE app.chatter_record_type ADD VALUE 'delivery_round';
ALTER TYPE app.chatter_record_type ADD VALUE 'bank_deposit';
