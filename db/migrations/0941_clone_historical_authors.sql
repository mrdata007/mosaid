-- A test copy (clone-company) carries no seats: its historical authors are anonymous ids in
-- app.company_record_actors (0550). These author columns were added after 0550 and still pointed at
-- public.memberships, so a source with a started/posted/cancelled stock count, supplier return or
-- cancelled production run could not be copied. Same change as 0550: historical attribution only.
-- Ordinary companies keep a real member for every author (the actor row exists for each membership).
ALTER TABLE public.stock_counts
  DROP CONSTRAINT stock_counts_company_id_started_by_fkey,
  DROP CONSTRAINT stock_counts_company_id_posted_by_fkey,
  DROP CONSTRAINT stock_counts_company_id_cancelled_by_fkey,
  ADD CONSTRAINT stock_counts_company_id_started_by_fkey
    FOREIGN KEY (company_id, started_by) REFERENCES app.company_record_actors (company_id, user_id),
  ADD CONSTRAINT stock_counts_company_id_posted_by_fkey
    FOREIGN KEY (company_id, posted_by) REFERENCES app.company_record_actors (company_id, user_id),
  ADD CONSTRAINT stock_counts_company_id_cancelled_by_fkey
    FOREIGN KEY (company_id, cancelled_by) REFERENCES app.company_record_actors (company_id, user_id);

ALTER TABLE public.supplier_returns
  DROP CONSTRAINT supplier_returns_company_id_created_by_fkey,
  DROP CONSTRAINT supplier_returns_company_id_posted_by_fkey,
  DROP CONSTRAINT supplier_returns_company_id_cancelled_by_fkey,
  ADD CONSTRAINT supplier_returns_company_id_created_by_fkey
    FOREIGN KEY (company_id, created_by) REFERENCES app.company_record_actors (company_id, user_id),
  ADD CONSTRAINT supplier_returns_company_id_posted_by_fkey
    FOREIGN KEY (company_id, posted_by) REFERENCES app.company_record_actors (company_id, user_id),
  ADD CONSTRAINT supplier_returns_company_id_cancelled_by_fkey
    FOREIGN KEY (company_id, cancelled_by) REFERENCES app.company_record_actors (company_id, user_id);

ALTER TABLE public.production_runs
  DROP CONSTRAINT production_runs_cancelled_by_fk,
  ADD CONSTRAINT production_runs_cancelled_by_fk
    FOREIGN KEY (company_id, cancelled_by) REFERENCES app.company_record_actors (company_id, user_id);
