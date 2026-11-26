CREATE INDEX text_checks_queue_page ON public.text_checks (company_id, status, requested_at, id);
CREATE INDEX text_checks_history_page ON public.text_checks (company_id, decided_at DESC, id) WHERE status <> 'waiting';

CREATE TABLE public.text_check_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  client_event_id uuid NOT NULL,
  decided_by uuid NOT NULL,
  decided_at timestamptz NOT NULL DEFAULT now(),
  approve boolean NOT NULL,
  note text,
  asked integer NOT NULL CHECK (asked BETWEEN 1 AND 100),
  approved integer NOT NULL CHECK (approved >= 0),
  rejected integer NOT NULL CHECK (rejected >= 0),
  skipped integer NOT NULL CHECK (skipped >= 0),
  results jsonb NOT NULL CHECK (jsonb_typeof(results) = 'array' AND jsonb_array_length(results) = asked),
  CHECK (asked = approved + rejected + skipped),
  CHECK ((approve AND rejected = 0) OR (NOT approve AND approved = 0 AND nullif(btrim(note), '') IS NOT NULL)),
  UNIQUE (company_id, id),
  UNIQUE (company_id, client_event_id),
  FOREIGN KEY (company_id, decided_by) REFERENCES app.company_record_actors(company_id, user_id)
);
ALTER TABLE public.text_check_batches OWNER TO app_owner;
ALTER TABLE public.text_check_batches ENABLE ROW LEVEL SECURITY;
CREATE POLICY text_check_batches_select ON public.text_check_batches FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('text.check')));
GRANT SELECT ON public.text_check_batches TO app_user;
CREATE TRIGGER immutable_batch BEFORE UPDATE OR DELETE ON public.text_check_batches
  FOR EACH ROW EXECUTE FUNCTION app.tg_append_only();
CREATE TRIGGER immutable_batch_truncate BEFORE TRUNCATE ON public.text_check_batches
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_append_only();

ALTER TABLE public.text_checks ADD COLUMN batch_id uuid,
  ADD FOREIGN KEY (company_id, batch_id) REFERENCES public.text_check_batches(company_id, id);
