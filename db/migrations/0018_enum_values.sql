-- 0018: new stock movement types (Plan 3 Task 1). Values only.
-- PostgreSQL refuses to USE an enum value in the transaction that adds it ("unsafe use of new
-- value"), and each migration is one transaction, so nothing else goes in this file: the values
-- are used from 0019 on.
--   revaluation        value-only correction (qty 0, no location)          — 0020
--   reversal           exact mirror of one earlier movement                 — 0020
--   production_output  finished product into stock when a run is closed     — 0021
--   delivery           goods out on a delivery note                         — later tasks
--   customer_return    goods back from a customer (credit note)             — later tasks
--   supplier_return    goods back to a supplier (supplier credit note)      — later tasks

ALTER TYPE app.movement_type ADD VALUE 'revaluation';
ALTER TYPE app.movement_type ADD VALUE 'reversal';
ALTER TYPE app.movement_type ADD VALUE 'production_output';
ALTER TYPE app.movement_type ADD VALUE 'delivery';
ALTER TYPE app.movement_type ADD VALUE 'customer_return';
ALTER TYPE app.movement_type ADD VALUE 'supplier_return';
